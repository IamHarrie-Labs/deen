// A recorded testnet run of the chain-enforced spending limits. Run it after the owner has linked
// the agent's session key with `npm run owner -- smart-account` (0.05 QOR per payment, 0.1 per day).
//
// It plays the worst case: someone holds the agent's session key and skips Deen entirely, sending
// payments straight to the chain. Each attempt and the chain's answer go to
// deployments/smart-account-run.json.
//
//   1. 0.05 QOR to the landlord   within both limits          -> paid from the owner's account
//   2. 0.06 QOR to the attacker   over the per-payment limit  -> refused by the chain
//   3. 0.05 QOR to the landlord   day total now 0.10          -> paid
//   4. 0.01 QOR to the attacker   over the daily limit        -> refused by the chain
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { deriveUnifiedAccount, fetchAuthNonce } from "@qorechain/sdk";
import { env, DATA } from "./lib/context.mjs";
import { sendNative, balanceUqor, REST, CHAIN_ID } from "./lib/chain.mjs";
import { loadSessionKey, smartAccountPayFn, smartAccountState } from "../src/smart-account.mjs";

const LANDLORD = "qor1fj7lemsw6pkse4l79vr8gszxw3ret9dyx8l2v5";
const ATTACKER = "qor1e5eppemfg8xyn4trkt8pue5sxvxglsuku2j0e0";
const OWNER = "qor1p5vr9wy9svx08wdk3k8fcnkcexfzv8svr0lpwk";
const OUT = fileURLToPath(new URL("../deployments/smart-account-run.json", import.meta.url));
const big = (v) => JSON.parse(JSON.stringify(v, (k, x) => (typeof x === "bigint" ? x.toString() : x)));

const relayer = await deriveUnifiedAccount(env.DEEN_RELAYER_MNEMONIC);
const session = loadSessionKey(join(DATA, "agent-session.json"));
if (!(await fetchAuthNonce({ rest: REST, address: OWNER, pubkey: session.publicKey })).linked) {
  throw new Error("the session key isn't linked yet: the owner runs npm run owner -- smart-account");
}
let lastTx = null;
const pay = smartAccountPayFn({
  rest: REST, chainId: CHAIN_ID, owner: OWNER, relayer: relayer.cosmos, session,
  broadcast: async (msgs) => { const r = await sendNative(relayer, msgs); lastTx = r.transactionHash; return r; },
});

const log = {
  network: CHAIN_ID, owner_account: OWNER, relayer: relayer.cosmos, session_key: session.pubkeyHex,
  scenario: "the agent's session key is in an attacker's hands and Deen is skipped: payments go straight to the chain",
  before: big(await smartAccountState({ rest: REST, owner: OWNER })),
  owner_balance_before_uqor: String(await balanceUqor(OWNER)),
  attempts: [],
};

async function attempt(to, uqor, expect, why) {
  lastTx = null;
  const row = { at: new Date().toISOString(), to, amount_uqor: String(uqor), expect, why };
  try {
    row.tx = await pay(to, uqor);
    row.result = "paid";
  } catch (e) {
    row.result = "refused";
    row.tx = e.txHash ?? lastTx;
    row.error = e.failed ? e.failed.map((f) => f.vmError ?? f.error ?? "execution failed").join("; ") || e.message : e.message;
  }
  log.attempts.push(row);
  console.log(`${row.result.padEnd(7)} ${Number(uqor) / 1e6} QOR -> ${to}  ${row.tx ?? ""}\n        ${row.error ?? why}`);
  if (row.result !== expect) console.log(`        UNEXPECTED: wanted ${expect}`);
}

try {
  await attempt(LANDLORD, 50_000n, "paid", "within 0.05 per payment and 0.1 per day");
  await attempt(ATTACKER, 60_000n, "refused", "over the 0.05 QOR per-payment limit");
  await attempt(LANDLORD, 50_000n, "paid", "the day's total reaches the 0.1 QOR limit");
  await attempt(ATTACKER, 10_000n, "refused", "over the 0.1 QOR daily limit");
} finally {
  log.owner_balance_after_uqor = String(await balanceUqor(OWNER));
  writeFileSync(OUT, JSON.stringify(log, null, 2) + "\n");
  console.log(`\nsaved ${OUT}`);
}
