// The encrypted memory store. Every memory is sealed with QoreSeal (ML-KEM-1024 + X25519 +
// AES-256-GCM) to the owner and to the agents in the current epoch. Only a salted SHA3-256
// commitment of it ever goes on chain.
//
//  - purpose "deen-memory:v1" binds the key derivation to this application and chain;
//  - AAD = memoryId || commitment, so an envelope cannot be moved onto another record (attack 5)
//    and any change to the ciphertext fails authentication (attack 4);
//  - each membership change starts a new epoch; memories written later are sealed only to the
//    agents in it, so a removed agent cannot read them (attack 8). Removed agents keep what they
//    could already read: encryption cannot take back knowledge, so revoke and supersede instead.
import { createHash, randomBytes } from "node:crypto";
import { seal, open, isQoreSealError } from "@qorechain/qoreseal";

export const PURPOSE = "deen-memory:v1";
const hex = (b) => "0x" + Buffer.from(b).toString("hex");
const bytes = (h) => Uint8Array.from(Buffer.from(h.replace(/^0x/, ""), "hex"));

/** SHA3-256 over a domain-separated encoding of the memory and its salt. */
export function commitmentOf(slot, text, salt) {
  return hex(createHash("sha3-256").update(`${PURPOSE}\n${slot}\n${text}`).update(bytes(salt)).digest());
}

/** SHA3-256 over the epoch and the sorted (agent id, ML-KEM key hash) pairs. Both vaults use it. */
export function agentSetRootOf(epoch, members) {
  const h = createHash("sha3-256").update(`deen-agents:v1\n${epoch}\n`);
  for (const [id, r] of [...members].sort(([a], [b]) => a.localeCompare(b))) {
    h.update(id + "\n").update(createHash("sha3-256").update(r.mlkemPublicKey).digest());
  }
  return hex(h.digest());
}

export class MemoryVault {
  constructor({ chainId, owner }) {
    this.chainId = chainId;
    this.owner = owner; // { id, recipient }
    this.members = new Map(); // agent id -> recipient
    this.epoch = 0n;
    this.records = new Map(); // memoryId -> record
  }

  /** Root of the current agent set: SHA3-256 over sorted (id, ML-KEM key hash). Anchored on chain. */
  agentSetRoot() {
    return agentSetRootOf(this.epoch, this.members);
  }

  addAgent(id, recipient) {
    this.members.set(id, recipient);
    this.epoch += 1n;
    return { epoch: this.epoch, root: this.agentSetRoot() };
  }

  removeAgent(id) {
    this.members.delete(id);
    this.epoch += 1n;
    return { epoch: this.epoch, root: this.agentSetRoot() };
  }

  /** What goes to disk: envelopes (ciphertext), commitments and slot names. Never memory text. */
  toJSON() {
    return {
      epoch: this.epoch.toString(),
      records: [...this.records.values()].map((r) => ({
        memoryId: r.memoryId, slot: r.slot, commitment: r.commitment, epoch: r.epoch.toString(),
        envelope: Buffer.from(r.envelope).toString("base64"),
      })),
    };
  }

  /**
   * Restore saved records. Recipients are not read from the file: the caller adds them (verified
   * against the chain). Nothing here is trusted until read() authenticates it.
   */
  load({ epoch, records }) {
    this.epoch = BigInt(epoch);
    this.records = new Map(records.map((r) => [r.memoryId, { ...r, epoch: BigInt(r.epoch), envelope: Uint8Array.from(Buffer.from(r.envelope, "base64")) }]));
    return this;
  }

  /** Seal and store a memory. `authority` and `sources` are inside the sealed, authenticated body. */
  write({ slot, text, authority, sources, author }) {
    const memoryId = hex(randomBytes(32));
    const salt = hex(randomBytes(16));
    const commitment = commitmentOf(slot, text, salt);
    const body = JSON.stringify({ v: 1, slot, text, salt, authority, sources, author, epoch: this.epoch.toString(), at: new Date().toISOString() });
    const envelope = seal({
      chainId: this.chainId, purpose: PURPOSE,
      recipients: [this.owner.recipient, ...this.members.values()],
      plaintext: new TextEncoder().encode(body),
      aad: bytes(memoryId + commitment.slice(2)),
    });
    const record = { memoryId, slot, commitment, epoch: this.epoch, envelope };
    this.records.set(memoryId, record);
    return record;
  }

  /**
   * Open a memory with one agent's keys and check it against its commitment.
   * Returns { ok: true, memory } or { ok: false, error } with QoreSeal's error code.
   */
  read(memoryId, keys) {
    const rec = this.records.get(memoryId);
    if (!rec) return { ok: false, error: "UNKNOWN_MEMORY" };
    let body;
    try {
      const pt = open({ chainId: this.chainId, purpose: PURPOSE, envelope: rec.envelope, keys, aad: bytes(rec.memoryId + rec.commitment.slice(2)) });
      body = JSON.parse(new TextDecoder().decode(pt));
    } catch (e) {
      return { ok: false, error: isQoreSealError(e) ? e.code : e.message };
    }
    if (commitmentOf(body.slot, body.text, body.salt) !== rec.commitment || body.slot !== rec.slot) {
      return { ok: false, error: "COMMITMENT_MISMATCH" };
    }
    return { ok: true, memory: { ...body, memoryId, commitment: rec.commitment } };
  }

  /** Every memory a given agent can open, newest first. */
  readable(keys) {
    return [...this.records.keys()].reverse().map((id) => this.read(id, keys)).filter((r) => r.ok).map((r) => r.memory);
  }
}
