// How Deen grows: measures both vaults on this machine and writes docs/data/scale.json.
//
//   npm run scale
//
// For each agent count it seals the same memory with MemoryVault (one QoreSeal envelope per memory,
// one ML-KEM-1024 + X25519 entry per reader) and with EpochVault (QoreSeal epoch keys: one sealed
// key per epoch, then one AES-256-GCM batch blob per memory). It also records what the chain pays,
// read from the gas of real diana transactions in deployments/diana-live.json.
import { readFileSync, writeFileSync } from "node:fs";
import { generateSealKeys, recipientOf } from "@qorechain/qoreseal";
import { MemoryVault } from "../src/vault.mjs";
import { EpochVault } from "../src/epoch-vault.mjs";
import { Authority } from "../src/authority.mjs";

const CHAIN = "qorechain-diana";
const COUNTS = [1, 2, 5, 10, 25, 50, 100];
const MEMORIES = 200; // memories per vault for the timing runs
const owner = generateSealKeys();
const agents = Array.from({ length: Math.max(...COUNTS) }, () => generateSealKeys());
const memo = (i) => ({ slot: "note:general", text: `Memory ${i}: the landlord prefers payment on the 1st.`, authority: Authority.USER_SESSION, sources: ["user"], author: "bench" });
const ms = (t0) => Number(process.hrtime.bigint() - t0) / 1e6;

function vaultWith(Vault, n) {
  const v = new Vault({ chainId: CHAIN, owner: { id: "owner", recipient: recipientOf(owner) } });
  agents.slice(0, n).forEach((k, i) => v.addAgent(`agent${i}`, recipientOf(k)));
  return v;
}

function measure(Vault, n) {
  const v = vaultWith(Vault, n);
  let t0 = process.hrtime.bigint();
  const ids = [];
  for (let i = 0; i < MEMORIES; i++) ids.push(v.write(memo(i)).memoryId);
  const writeMs = ms(t0) / MEMORIES;
  const reader = agents[0];
  t0 = process.hrtime.bigint();
  for (const id of ids) if (!v.read(id, reader).ok) throw new Error("read failed");
  const readMs = ms(t0) / MEMORIES;
  const json = JSON.stringify(v.toJSON());
  const bytesPerMemory = v.records.get(ids[0]).envelope.length;
  return { bytesPerMemory, writeMs: +writeMs.toFixed(3), readMs: +readMs.toFixed(3), vaultKiB: Math.round(json.length / 1024) };
}

const rows = [];
for (const n of COUNTS) {
  const perMemory = measure(MemoryVault, n);
  const epoch = measure(EpochVault, n);
  rows.push({ agents: n, perMemory, epoch });
  console.log(`${String(n).padStart(3)} agents | MemoryVault ${String(perMemory.bytesPerMemory).padStart(7)} B/memory, write ${perMemory.writeMs} ms, read ${perMemory.readMs} ms | EpochVault ${String(epoch.bytesPerMemory).padStart(4)} B/memory, write ${epoch.writeMs} ms, read ${epoch.readMs} ms`);
}

const live = JSON.parse(readFileSync(new URL("../deployments/diana-live.json", import.meta.url), "utf8"));
const gas = Object.fromEntries(live.steps.filter((s) => s.gasUsed).map((s) => [s.step, { gasUsed: Number(s.gasUsed), tx: s.tx }]));

const out = {
  measuredAt: new Date().toISOString(),
  machine: `${process.platform} ${process.arch}, node ${process.version}`,
  memoriesPerRun: MEMORIES,
  note: "Times are per memory on the machine above; sizes are exact. The reader is one agent. EpochVault's read includes opening the epoch key once per epoch.",
  rows,
  chain: {
    note: "Only approvals, revocations and agent-set changes touch the chain. Writing or reading a memory never does, so chain cost does not grow with the number of memories or agents.",
    gas,
    onChainPerApprovedMemory: "one 32-byte SHA3-256 commitment and a memory id; the text and the ciphertext stay off chain",
  },
};
writeFileSync(new URL("../docs/data/scale.json", import.meta.url), JSON.stringify(out, null, 2) + "\n");
console.log("wrote docs/data/scale.json");
