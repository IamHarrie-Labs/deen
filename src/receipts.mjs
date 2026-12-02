// Decision receipts. Every pay call, paid or refused, leaves a receipt that says which memory
// decided it, which approval stood behind that memory, and which claims were ignored. The agent
// signs each receipt with its ML-DSA-87 key (qorechain-pqc), in QoreChain's message-signing format, and each one
// carries the hash of the one before, so a log cannot be edited, reordered or trimmed in the
// middle without the break showing.
//
// This is the evidence an auditor or a payables team asks for after the fact: who decided, on
// what basis, and what was turned away.
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { messagePqSignBytes } from "@qorechain/qoresign";
// ML-DSA-87 itself comes from qorechain-pqc, QoreChain's reference PQC library that is byte-compatible
// with its Rust, Go, Python, Java and C builds. QoreSign supplies the message sign-bytes format.
import { mldsa87, batchVerify } from "@qorechain/pqc";

export const RECEIPT_VERSION = "deen-receipt/1";

/** JSON with sorted keys and bigints as strings: the exact bytes that are hashed and signed. */
export function canonical(value) {
  if (typeof value === "bigint") return JSON.stringify(value.toString());
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).filter((k) => value[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

const bodyOf = ({ hash, signature, ...body }) => body;
export const receiptHash = (receipt) => "0x" + createHash("sha3-256").update(canonical(bodyOf(receipt))).digest("hex");

/** Build and sign a receipt for one pay decision. `signer` is the agent's ML-DSA-87 key pair. */
export function makeReceipt({ chainId, registry, owner, agent, payee, amountUqor, token, result, prev, signer, at = new Date() }) {
  const body = {
    v: RECEIPT_VERSION, at: at.toISOString(), chain_id: chainId, registry, owner, agent,
    payee, amount_uqor: BigInt(amountUqor).toString(),
    // QOR receipts leave this out, so receipts written before fUSD keep their hashes;
    // for fUSD, amount_uqor holds fUSD base units (also 6 decimals)
    token: token && token !== "QOR" ? token : undefined,
    decision: result.paid ? "paid" : "refused",
    to: result.paid ? result.address : null, tx: result.tx ?? null,
    because: result.because ?? null, memory_id: result.memoryId ?? null, limit: result.limit ?? null,
    ignored: result.ignored ?? [], prev: prev ?? null,
  };
  const hash = receiptHash(body);
  const signature = signer
    ? "0x" + Buffer.from(mldsa87.sign(signer.secretKey, messagePqSignBytes(chainId, canonical(body)))).toString("hex")
    : null;
  return { ...body, hash, signature };
}

/** Check a list of receipts: every hash, every link to the previous one, then every signature in
 *  one qorechain-pqc batchVerify pass. */
export function verifyReceipts(receipts, publicKey) {
  let prev = null;
  const items = [];
  for (const [i, r] of receipts.entries()) {
    const fail = (error) => ({ ok: false, count: receipts.length, index: i, error });
    if (r.v !== RECEIPT_VERSION) return fail("unknown receipt version");
    if (r.prev !== prev) return fail("chain broken: prev does not match the receipt before it");
    if (receiptHash(r) !== r.hash) return fail("hash does not match the receipt's contents");
    if (publicKey) {
      if (!r.signature) return fail("unsigned receipt");
      items.push({ publicKey, message: messagePqSignBytes(r.chain_id, canonical(bodyOf(r))), signature: Uint8Array.from(Buffer.from(r.signature.slice(2), "hex")) });
    }
    prev = r.hash;
  }
  const bad = publicKey ? batchVerify(mldsa87, items) : -1;
  if (bad !== -1) return { ok: false, count: receipts.length, index: bad, error: "bad ML-DSA-87 signature" };
  return { ok: true, count: receipts.length, head: prev };
}

/** An append-only receipt log, in memory or in a JSON Lines file. */
export function receiptLog({ path, signer, chainId, registry, owner, agent }) {
  const mem = [];
  const all = () => (path ? (existsSync(path) ? readFileSync(path, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []) : mem);
  return {
    all,
    record({ payee, amountUqor, token, result }) {
      const list = all();
      const r = makeReceipt({ chainId, registry, owner, agent, payee, amountUqor, token, result, prev: list.at(-1)?.hash ?? null, signer });
      if (path) { mkdirSync(dirname(path), { recursive: true }); appendFileSync(path, JSON.stringify(r) + "\n"); }
      else mem.push(r);
      return r;
    },
    verify: (publicKey = signer?.publicKey) => verifyReceipts(all(), publicKey),
  };
}
