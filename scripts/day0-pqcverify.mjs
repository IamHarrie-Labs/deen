// Day 0 risk gate for Deen.
// Question: does a QoreSign message signature (ML-DSA-87 over "qorechain-msg-v1|<chainId>|" || data)
// verify through the live pqcVerify precompile (0x...0a01) on qorechain-diana?
// If yes, the Deen MemoryRegistry contract can check owner approvals on chain.
import { randomBytes } from "node:crypto";
import { pqKeyFromSeed, pqSign, pqVerify, messagePqSignBytes } from "@qorechain/qoresign";
import { createPublicClient, http, encodeAbiParameters, keccak256, toHex, parseAbi } from "viem";

const RPC = process.env.QORE_EVM_RPC ?? "https://evm-testnet.qore.host";
const COSMOS_CHAIN_ID = process.env.QORE_CHAIN_ID ?? "qorechain-diana";
const PQC_VERIFY = "0x0000000000000000000000000000000000000a01";
const PQC_STATUS = "0x0000000000000000000000000000000000000a02";
const abi = parseAbi([
  "function pqcVerify(bytes pubkey, bytes signature, bytes message) view returns (bool)",
  "function pqcKeyStatus(address account) view returns (bool registered, uint8 algorithmId, bytes pubkey, bool possessionProven)",
]);
const client = createPublicClient({ transport: http(RPC) });

// The exact bytes a Deen owner approval will sign (same layout the contract rebuilds).
const evmChainId = await client.getChainId();
const data = encodeAbiParameters(
  [{ type: "string" }, { type: "uint256" }, { type: "address" }, { type: "address" }, { type: "uint256" },
   { type: "uint256" }, { type: "uint8" }, { type: "bytes32" }, { type: "bytes32" }, { type: "uint8" }],
  ["DEEN-v1", BigInt(evmChainId), "0x000000000000000000000000000000000000a1e0", "0x0000000000000000000000000000000000000001",
   1n, 2000000000n, 1, keccak256(toHex("memory-1")), keccak256(toHex("commitment")), 4],
);

const key = pqKeyFromSeed(randomBytes(32));
const signed = messagePqSignBytes(COSMOS_CHAIN_ID, new Uint8Array(Buffer.from(data.slice(2), "hex")));

async function verify(label, pub, sig, msg, expect) {
  const args = [toHex(pub), toHex(sig), toHex(msg)];
  const got = await client.readContract({ address: PQC_VERIFY, abi, functionName: "pqcVerify", args });
  let gas = "n/a";
  try { gas = (await client.estimateContractGas({ address: PQC_VERIFY, abi, functionName: "pqcVerify", args, account: "0x0000000000000000000000000000000000000001" })).toString(); } catch {}
  const ok = got === expect;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label.padEnd(44)} chain=${got} expected=${expect} gas~${gas}`);
  return ok;
}

console.log(`RPC ${RPC}  evmChainId ${evmChainId}  pq domain chainId "${COSMOS_CHAIN_ID}"`);
console.log(`pubkey ${key.publicKey.length} B, message ${signed.length} B`);
const det = pqSign(key.secretKey, signed);
const hedged = pqSign(key.secretKey, signed, { hedged: true });
console.log(`sig ${det.length} B, local verify: ${pqVerify(key.publicKey, signed, det)}`);

const tamperedMsg = signed.slice(); tamperedMsg[tamperedMsg.length - 1] ^= 1;
const tamperedSig = det.slice(); tamperedSig[100] ^= 1;
const otherKey = pqKeyFromSeed(randomBytes(32));
const rawData = new Uint8Array(Buffer.from(data.slice(2), "hex")); // signature over prefixed bytes, checked against unprefixed

const results = [
  await verify("deterministic signature, prefixed message", key.publicKey, det, signed, true),
  await verify("hedged signature, prefixed message", key.publicKey, hedged, signed, true),
  await verify("one message bit flipped", key.publicKey, det, tamperedMsg, false),
  await verify("one signature bit flipped", key.publicKey, tamperedSig, signed, false),
  await verify("wrong public key", otherKey.publicKey, det, signed, false),
  await verify("prefix missing (raw data)", key.publicKey, det, rawData, false),
];

const st = await client.readContract({ address: PQC_STATUS, abi, functionName: "pqcKeyStatus", args: ["0x0000000000000000000000000000000000000001"] });
console.log(`pqcKeyStatus(0x..01) -> registered=${st[0]} alg=${st[1]} pubkeyLen=${(st[2].length - 2) / 2} possessionProven=${st[3]}`);

const pass = results.every(Boolean);
console.log(pass ? "\nDAY 0 GATE: PASSED" : "\nDAY 0 GATE: FAILED");
process.exit(pass ? 0 : 1);
