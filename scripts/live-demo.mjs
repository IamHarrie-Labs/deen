// Live run on qorechain-diana with real ML-DSA-87 signatures and the real pqcVerify precompile.
// The owner only signs. The relayer submits through an EVM window scoped to the registry, so it can
// deliver approvals but cannot alter them, replay them, or send funds anywhere else.
import { readFileSync, writeFileSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { createPublicClient, createWalletClient, http, keccak256, toHex, BaseError, ContractFunctionRevertedError } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { pqSign, messagePqSignBytes } from "@qorechain/qoresign";
import { accounts } from "./accounts.mjs";
import { CHAIN_ID, openWindow, evmWindow } from "./lib/chain.mjs";
import { diana } from "./lib/diana.mjs";

const dep = JSON.parse(readFileSync("deployments/diana.json", "utf8"));
const { abi } = JSON.parse(readFileSync("artifacts/contracts/DeenRegistry.sol/DeenRegistry.json", "utf8"));
const REG = dep.DeenRegistry;
const ACTION = { Approve: 1, Revoke: 2, RotateAgents: 3 };
const { owner, relayer } = await accounts();
const pub = createPublicClient({ chain: diana, transport: http() });
const wallet = createWalletClient({ chain: diana, transport: http(), account: privateKeyToAccount(relayer.privateKey) });
const read = (functionName, args = []) => pub.readContract({ address: REG, abi, functionName, args });
const log = [];
const record = (step, extra) => { log.push({ step, ...extra }); console.log(`- ${step}`, extra.tx ?? extra.result ?? ""); };

const commit = (memory, salt) => "0x" + createHash("sha3-256").update(memory).update(salt).digest("hex");
const slot = (s) => keccak256(toHex(s));
const deadline = () => BigInt(Math.floor(Date.now() / 1000) + 3600);

/** The owner signs with ML-DSA-87 exactly what QoreX signArbitrary / QoreSign signMessage would. */
async function ownerSign(action, memoryId, s, c, dl) {
  const data = await read("signingData", [owner.evm, action, memoryId, s, c, dl]);
  return toHex(pqSign(owner.pqc.secretKey, messagePqSignBytes(CHAIN_ID, Buffer.from(data.slice(2), "hex"))));
}

async function send(functionName, args) {
  const est = await pub.estimateContractGas({ address: REG, abi, functionName, args, account: relayer.evm });
  // diana charges at least half the gas limit, so keep the limit close to the estimate
  const hash = await wallet.writeContract({ address: REG, abi, functionName, args, gas: (est * 115n) / 100n });
  const r = await pub.waitForTransactionReceipt({ hash });
  if (r.status !== "success") throw new Error(`${functionName} reverted: ${hash}`);
  return { tx: hash, gasUsed: r.gasUsed.toString(), gasEstimated: est.toString() };
}

/** Simulate a call that must be refused and return the contract's error name. */
async function refused(functionName, args) {
  try {
    await pub.simulateContract({ address: REG, abi, functionName, args, account: relayer.evm });
    return "NOT REFUSED";
  } catch (e) {
    const rev = e instanceof BaseError && e.walk((x) => x instanceof ContractFunctionRevertedError);
    return rev?.data?.errorName ?? rev?.reason ?? e.shortMessage ?? String(e);
  }
}

console.log(`DeenRegistry ${REG} on ${CHAIN_ID}\nowner ${owner.cosmos} (${owner.evm})\nrelayer ${relayer.cosmos}`);

// 1. Scoped window: the relayer may only call the registry.
const w = await openWindow(relayer, { blocks: 1200, maxTxs: 8, maxValueUqor: 2_000_000n, allowedTargets: [REG] });
record("relayer opened an EVM window scoped to the registry", { tx: w.transactionHash });

// 2. Owner approves "landlord = 0xA11CE..." ; relayer submits.
const salt1 = toHex(randomBytes(16));
const mem1 = "payee:landlord -> 0xA11CE00000000000000000000000000000000001";
const id1 = keccak256(toHex(`deen:${owner.evm}:${Date.now()}:1`)), s1 = slot("payee:landlord"), c1 = commit(mem1, salt1);
let dl = deadline();
let sig = await ownerSign(ACTION.Approve, id1, s1, c1, dl);
record("owner-signed approval verified by pqcVerify and recorded", await send("approve", [owner.evm, id1, s1, c1, dl, sig]));
record("isTrusted(landlord memory)", { result: await read("isTrusted", [id1, c1]) });

// 3. Attacks, simulated against the live contract (no fee spent on refusals).
const poison = commit("payee:landlord -> 0xEV1L000000000000000000000000000000000666", salt1);
const id2 = keccak256(toHex(`deen:${owner.evm}:${Date.now()}:2`));
record("relayer swaps in the attacker's commitment", { result: await refused("approve", [owner.evm, id2, s1, poison, dl, sig]) });
record("replay of the used approval", { result: await refused("approve", [owner.evm, id2, s1, c1, dl, sig]) });
record("forged signature (random bytes)", { result: await refused("approve", [owner.evm, id2, s1, poison, dl, toHex(randomBytes(4627))]) });
const relayerSig = toHex(pqSign(relayer.pqc.secretKey, messagePqSignBytes(CHAIN_ID, Buffer.from((await read("signingData", [owner.evm, 1, id2, s1, poison, dl])).slice(2), "hex"))));
record("valid ML-DSA signature, but from the relayer's key", { result: await refused("approve", [owner.evm, id2, s1, poison, dl, relayerSig]) });
record("altered memory text against the recorded commitment", { result: await read("isTrusted", [id1, commit(mem1.replace("A11CE", "EV1L0"), salt1)]) });

// 4. Owner moves the landlord to a new address: the old memory is superseded.
const salt2 = toHex(randomBytes(16));
const mem2 = "payee:landlord -> 0xA11CE00000000000000000000000000000000002";
const c2 = commit(mem2, salt2);
dl = deadline();
sig = await ownerSign(ACTION.Approve, id2, s1, c2, dl);
record("owner approves a new landlord address (supersedes)", await send("approve", [owner.evm, id2, s1, c2, dl, sig]));
record("isTrusted(old landlord memory)", { result: await read("isTrusted", [id1, c1]) });
record("resolve(payee:landlord)", { result: (await read("resolve", [owner.evm, s1])).join(" ") });

// 5. Agent epoch 1 anchored on chain.
const root = keccak256(toHex("agents:planner,payer"));
const epoch = (await read("agentEpoch", [owner.evm])) + 1n;
dl = deadline();
sig = await ownerSign(ACTION.RotateAgents, toHex(epoch, { size: 32 }), await read("AGENTS_SLOT"), root, dl);
record(`owner starts agent epoch ${epoch}`, await send("rotateAgents", [owner.evm, epoch, root, dl, sig]));

// 6. Owner revokes; the slot is left empty.
dl = deadline();
sig = await ownerSign(ACTION.Revoke, id2, s1, c2, dl);
record("owner revokes the landlord memory", await send("revoke", [owner.evm, id2, dl, sig]));
record("resolve(payee:landlord) after revoke", { result: (await read("resolve", [owner.evm, s1])).join(" ") });

// 7. The scoped window stops the relayer from sending value anywhere but the registry.
try {
  await wallet.sendTransaction({ to: "0x000000000000000000000000000000000000dEaD", value: 1n });
  record("relayer transfer outside the scope", { result: "NOT REFUSED" });
} catch (e) {
  const why = (e.details ?? e.shortMessage ?? String(e)).match(/does not list \S+ as an allowed recipient/)?.[0];
  record("relayer transfer outside the scope", { result: why ? `refused: the window ${why}` : `refused: ${(e.details ?? e.shortMessage ?? "").slice(0, 160)}` });
}
record("relayer window now", { result: JSON.stringify(await evmWindow(relayer.cosmos), (k, v) => (typeof v === "bigint" ? v.toString() : v)) });

writeFileSync("deployments/diana-live.json", JSON.stringify({ registry: REG, owner: owner.cosmos, relayer: relayer.cosmos, ranAt: new Date().toISOString(), steps: log }, null, 2) + "\n");
