// Writes docs/data/registry-logs.json: the DeenRegistry event logs up to the current block.
// The site's Live panel starts from this file, confirms every entry against its on-chain receipt,
// and reads only the blocks after it live. Run: npm run live:checkpoint
import { writeFileSync } from "node:fs";

const RPC = "https://evm-testnet.qore.host";
const REGISTRY = "0x6a1e3c4ad78d36bcb50b8b564d179672dea3f48d";
const DEPLOY_BLOCK = 10972613;
const RANGE = 10000;

let id = 0;
async function rpc(method, params) {
  const r = await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) });
  const j = await r.json();
  if (j.error) throw new Error(`${method}: ${j.error.message}`);
  return j.result;
}

const latest = parseInt(await rpc("eth_blockNumber", []), 16);
const logs = [];
for (let from = DEPLOY_BLOCK; from <= latest; from += RANGE) {
  const to = Math.min(from + RANGE - 1, latest);
  const part = await rpc("eth_getLogs", [{ address: REGISTRY, fromBlock: "0x" + from.toString(16), toBlock: "0x" + to.toString(16) }]);
  logs.push(...part.map((l) => ({ topics: l.topics, data: l.data, blockNumber: l.blockNumber, transactionHash: l.transactionHash, logIndex: l.logIndex })));
}
const out = { registry: REGISTRY, scannedTo: latest, writtenAt: new Date().toISOString(), logs };
writeFileSync(new URL("../docs/data/registry-logs.json", import.meta.url), JSON.stringify(out, null, 2) + "\n");
console.log(`${logs.length} registry events up to block ${latest}`);
