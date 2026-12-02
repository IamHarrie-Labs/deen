// The owner's side of Deen, run by a person in their own terminal, never by an agent.
//
//   npm run owner -- init                 publish the owner's recipient card (once)
//   npm run owner -- list                 memories that can be approved
//   npm run owner -- approve <memoryId>   read it, then sign it with the owner's ML-DSA-87 key
//   npm run owner -- alerts               attempts to change a signed payee or limit
//   npm run owner -- receipts             every pay decision; signatures and hash chain checked
//   npm run owner -- smart-account [per-payment QOR] [daily QOR] [per-payment fUSD] [daily fUSD]
//                                         let the agent pay from YOUR account, within limits the chain enforces
//   npm run owner -- smart-account-status what the chain holds: the rule and the linked keys
//   npm run owner -- revoke-agent         cut the agent's session key off
//
// On a real deployment the owner's mnemonic is not on the agent's machine at all: use QoreX
// (DEEN_QOREX_OWNER). This scripted owner exists so the demo can run on one computer.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { deriveUnifiedAccount } from "@qorechain/sdk";
import { env, DATA, OWNER_FILE, context, sealIdentity, recipientFor } from "./lib/context.mjs";
import { AUTHORITY_NAME, isSensitive } from "../src/authority.mjs";
import { ownerSign } from "../src/registry.mjs";
import { securityEvents, approvalWarnings, trustedValue } from "../src/alerts.mjs";
import { verifyReceipts } from "../src/receipts.mjs";
import { parseQor } from "../src/amount.mjs";
import { loadSessionKey, linkAgentMsgs, revokeAgentMsg, smartAccountState, MAX_TTL_SECONDS } from "../src/smart-account.mjs";
import { sendNative, REST, CHAIN_ID } from "./lib/chain.mjs";

const [command, memoryId, arg2, arg3, arg4] = process.argv.slice(2);
if (!env.DEEN_OWNER_MNEMONIC) throw new Error("no .env: run npm run accounts, then npm run setup");
const owner = await deriveUnifiedAccount(env.DEEN_OWNER_MNEMONIC);

if (command === "init") {
  const id = await sealIdentity(owner, env.DEEN_OWNER_MNEMONIC);
  await recipientFor(id.card);
  mkdirSync(DATA, { recursive: true });
  writeFileSync(OWNER_FILE, JSON.stringify({ card: id.card }, null, 2) + "\n");
  console.log(`${id.tx ? "published the owner's ML-KEM-1024 key: " + id.tx + "\n" : ""}owner ${owner.cosmos}: recipient card verified against the chain and saved`);
} else if (command === "receipts") {
  const c = await context();
  const path = join(DATA, "receipts.jsonl");
  const list = existsSync(path) ? readFileSync(path, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
  for (const r of list) {
    console.log(`${r.at}  ${r.decision.padEnd(7)} ${r.payee}  ${Number(r.amount_uqor) / 1e6} ${r.token ?? "QOR"}  ${r.to ?? "-"}  ${r.tx ?? ""}`);
    console.log(`  ${r.because}${r.ignored.length ? `\n  ignored: ${r.ignored.join("; ")}` : ""}`);
  }
  const v = verifyReceipts(list, c.relayer.pqc.publicKey);
  console.log(v.ok
    ? `\n${v.count} receipt(s): hash chain intact, every ML-DSA-87 signature valid`
    : `\nRECEIPT LOG FAILED ITS CHECK at #${v.index}: ${v.error}`);
} else if (command === "list" || command === "approve" || command === "alerts") {
  const c = await context();
  const vault = c.store.load();
  const ownerSeal = (await sealIdentity(owner, env.DEEN_OWNER_MNEMONIC)).keys; // the owner reads with their own keys
  if (command === "alerts") {
    const events = await securityEvents({ vault, keys: ownerSeal, registry: c.registry, ownerEvm: c.owner.evm });
    for (const e of events) {
      console.log(`[${e.severity.toUpperCase()}] ${e.kind}: ${e.slot}\n  claimed: ${e.claimed}\n  signed:  ${e.trusted ?? "(nothing signed yet)"}`);
      console.log(`  from ${e.origin} via ${e.sources.join(", ")}\n  ${e.advice}\n`);
    }
    if (!events.length) console.log("no attempts to change a signed payee or limit");
  } else if (command === "list") {
    const found = vault.readable(ownerSeal).filter((m) => isSensitive(m.slot));
    for (const m of found) console.log(`${m.memoryId}\n  ${m.slot} = ${m.text}\n  ${AUTHORITY_NAME[m.authority]} via ${m.sources.join(", ")}`);
    if (!found.length) console.log("nothing to approve yet");
  } else {
    if (c.qorex) throw new Error("DEEN_QOREX_OWNER is set: approve in QoreX instead");
    if (!process.stdin.isTTY) throw new Error("approve needs a person at an interactive terminal");
    const opened = vault.read(memoryId, ownerSeal);
    if (!opened.ok) throw new Error(`cannot open ${memoryId}: ${opened.error}`);
    const m = opened.memory;
    if (!isSensitive(m.slot)) throw new Error(`${m.slot} needs no approval`);
    let confirmed = false;
    const signFn = async (action, id, slot, commitment, deadline) => {
      const text = await c.registry.signingText(owner.evm, action, id, slot, commitment, deadline);
      const warnings = approvalWarnings(m, await trustedValue({ vault, keys: ownerSeal, registry: c.registry, ownerEvm: c.owner.evm, slot: m.slot }));
      console.log(`\n  ${m.slot}\n  ${m.text}\n  first seen as ${AUTHORITY_NAME[m.authority]} via ${m.sources.join(", ")}`);
      for (const w of warnings) console.log(`\n  WARNING: ${w}`);
      console.log(`\n${text}\n`);
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      confirmed = (await rl.question(`Check the value above. Type "yes" to sign it: `)).trim() === "yes";
      rl.close();
      if (!confirmed) throw new Error("not signed");
      return ownerSign(c.registry, owner, action, id, slot, commitment, deadline);
    };
    try {
      const r = await c.submitApproval(m, signFn);
      console.log(`approved on chain: ${r.tx} (gas ${r.gasUsed})`);
    } catch (e) {
      if (confirmed || e.message !== "not signed") throw e;
      console.log("not signed; nothing was sent");
    }
  }
} else if (command === "smart-account" || command === "revoke-agent") {
  if (!process.stdin.isTTY) throw new Error(`${command} needs a person at an interactive terminal`);
  const session = loadSessionKey(join(DATA, "agent-session.json"));
  let msgs, terms;
  if (command === "smart-account") {
    const perTxUqor = parseQor(memoryId ?? "0.05"), dailyUqor = parseQor(arg2 ?? "0.1");
    const fusd = arg3 ? { fusdPerTx: parseQor(arg3), fusdDaily: parseQor(arg4 ?? arg3) } : {};
    msgs = linkAgentMsgs({ chainId: CHAIN_ID, owner: owner.cosmos, session, perTxUqor, dailyUqor, ...fusd });
    terms = [
      `Let Deen's agent pay from YOUR account ${owner.cosmos}`,
      `  agent session key (ed25519): ${session.pubkeyHex}`,
      `  permission: send ${arg3 ? "QOR and fUSD" : "QOR"} only (no staking, voting, contracts or EVM calls)`,
      `  at most ${Number(perTxUqor) / 1e6} QOR per payment and ${Number(dailyUqor) / 1e6} QOR per UTC day, enforced by the chain`,
      ...(arg3 ? [`  at most ${Number(fusd.fusdPerTx) / 1e6} fUSD per payment and ${Number(fusd.fusdDaily) / 1e6} fUSD per UTC day`] : []),
      `  expires in ${MAX_TTL_SECONDS / 3600} hours; revoke any time with: npm run owner -- revoke-agent`,
      `  this REPLACES any spending rules already on your account`,
    ];
  } else {
    msgs = [revokeAgentMsg({ owner: owner.cosmos, session })];
    terms = [`Revoke Deen's agent session key ${session.pubkeyHex} on ${owner.cosmos}`];
  }
  console.log(`\n${terms.join("\n")}\n`);
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const ok = (await rl.question(`Type "yes" to sign this with your key: `)).trim() === "yes";
  rl.close();
  if (!ok) { console.log("not signed; nothing was sent"); process.exit(0); }
  const res = await sendNative(owner, msgs);
  console.log(`signed and sent: ${res.transactionHash} (gas ${res.gasUsed})`);
} else if (command === "smart-account-status") {
  const { rules, keys } = await smartAccountState({ rest: REST, owner: owner.cosmos });
  const j = (v) => JSON.stringify(v, (k, x) => (typeof x === "bigint" ? x.toString() : x), 2);
  console.log(`spending rules on ${owner.cosmos}:
${j(rules)}
linked keys:
${j(keys)}`);
} else {
  console.log("usage: npm run owner -- init | list | approve <memoryId> | alerts | receipts | smart-account [per] [daily] | smart-account-status | revoke-agent");
}
