// One-time on-chain setup: register both accounts' ML-DSA-87 keys (with proof of possession) and
// move a little QOR from the relayer (funded by the faucet) to the owner.
import { accounts } from "./accounts.mjs";
import { balanceUqor, registerPqcKey, pqcStatus, sendNative, bankSendMsg } from "./lib/chain.mjs";

const { owner, relayer } = await accounts();
const OWNER_FUND = 5_000_000n; // 5 QOR: enough for the owner's registration and later key operations

async function ensureRegistered(name, acct) {
  const st = await pqcStatus(acct.cosmos);
  if (st?.registered) {
    console.log(`${name}: key already registered (possession proven: ${st.possessionProven ?? st.possession_proven})`);
    return;
  }
  const res = await registerPqcKey(acct);
  console.log(`${name}: registered ML-DSA-87 key with proof of possession, tx ${res.transactionHash}`);
}

const relayerBal = await balanceUqor(relayer.cosmos);
console.log(`relayer ${relayer.cosmos} balance ${relayerBal} uqor`);
if (relayerBal === 0n) {
  throw new Error("The relayer has no QOR. Fund it from the Dashboard faucet first: https://docs.qorechain.io/dashboard/faucet");
}
await ensureRegistered("relayer", relayer);

if ((await balanceUqor(owner.cosmos)) < 1_000_000n) {
  const res = await sendNative(relayer, [bankSendMsg(relayer.cosmos, owner.cosmos, OWNER_FUND)]);
  console.log(`relayer -> owner ${OWNER_FUND} uqor, tx ${res.transactionHash}`);
}
await ensureRegistered("owner", owner);

for (const [name, a] of [["owner", owner], ["relayer", relayer]]) {
  console.log(name, a.cosmos, "balance", await balanceUqor(a.cosmos), "status", JSON.stringify(await pqcStatus(a.cosmos), (k, v) => (k === "publicKey" || k === "public_key" ? `<${v?.length ?? 0}>` : typeof v === "bigint" ? v.toString() : v)));
}
