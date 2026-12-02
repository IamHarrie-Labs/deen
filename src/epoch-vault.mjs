// The vault for many agents. MemoryVault seals every memory to every reader, so each memory grows by
// one 1,664-byte ML-KEM-1024 + X25519 entry per agent. EpochVault uses QoreSeal's epoch keys instead:
//
//  - each agent-set change (an "epoch") gets a fresh 32-byte key from QoreSeal's EpochKeyManager,
//    sealed ONCE to the owner and the agents of that epoch (the "distribution" envelope);
//  - each memory is then a QoreSeal batch blob under that epoch key: 83 bytes plus the context
//    and the memory, whatever the number of agents;
//  - an agent opens the distribution once per epoch (one ML-KEM decapsulation), then every memory
//    of that epoch with AES-256-GCM alone.
//
// Same interface, same guarantees as MemoryVault, and the same attack tests run against both:
//  - the batch context is "deen-memory:v1/" + SHA3-256(memoryId || commitment) and is authenticated, so a
//    blob moved onto another record is refused (attack 5) and an altered blob fails (attack 4);
//  - removing an agent starts an epoch whose key is never sealed to it (attack 8);
//  - the epoch keys themselves are never written to disk. After a reload the writer starts a new
//    epoch; earlier epochs stay readable through their stored distribution envelopes.
import { createHash, randomBytes } from "node:crypto";
import { EpochKeyManager, openEpochKey, sealBatch, openBatch, isQoreSealError } from "@qorechain/qoreseal";
import { PURPOSE, commitmentOf, agentSetRootOf } from "./vault.mjs";

const EPOCH_PURPOSE = "deen-epoch:v1";
const hex = (b) => "0x" + Buffer.from(b).toString("hex");
const b64 = (u) => Buffer.from(u).toString("base64");
const unb64 = (s) => Uint8Array.from(Buffer.from(s, "base64"));
// QoreSeal batch contexts are at most 128 characters of [A-Za-z0-9._:/-], so the record is bound
// through a digest: "deen-memory:v1/" + SHA3-256(memoryId || commitment).
const contextOf = (memoryId, commitment) =>
  `${PURPOSE}/` + createHash("sha3-256").update(`${memoryId}${commitment}`).digest("hex");

export class EpochVault {
  constructor({ chainId, owner }) {
    this.chainId = chainId;
    this.owner = owner; // { id, recipient }
    this.members = new Map(); // agent id -> recipient
    this.epoch = 0n; // agent-set epoch anchored on chain (same numbering as MemoryVault)
    this.records = new Map(); // memoryId -> { memoryId, slot, commitment, epoch, epochId, envelope }
    this.distributions = new Map(); // epochId -> epoch key sealed to that epoch's readers
    this.opened = new WeakMap(); // reader keys -> Map(epochId -> epoch key), so each epoch is opened once
    this.manager = null;
    this.current = null; // epochId the writer seals under
    this.batch = 0;
  }

  /** Root of the current agent set: SHA3-256 over sorted (id, ML-KEM key hash). Anchored on chain. */
  agentSetRoot() {
    return agentSetRootOf(this.epoch, this.members); // the same root MemoryVault anchors
  }

  /** A new epoch key for the owner plus the current agents; only its sealed copy is kept. */
  #rotate() {
    this.manager = new EpochKeyManager({
      chainId: this.chainId, purpose: EPOCH_PURPOSE,
      members: { [`owner:${this.owner.id}`]: this.owner.recipient, ...Object.fromEntries(this.members) },
    });
    this.current = hex(randomBytes(16));
    this.distributions.set(this.current, this.manager.distribution());
    this.batch = 0;
  }

  addAgent(id, recipient) {
    this.members.set(id, recipient);
    this.epoch += 1n;
    this.manager = null; // the next write starts a new epoch key that includes this agent
    return { epoch: this.epoch, root: this.agentSetRoot() };
  }

  removeAgent(id) {
    this.members.delete(id);
    this.epoch += 1n;
    this.manager = null; // the next write uses a key the removed agent never receives
    return { epoch: this.epoch, root: this.agentSetRoot() };
  }

  /** What goes to disk: distribution envelopes and batch blobs (ciphertext), commitments, slot names. */
  toJSON() {
    return {
      kind: "epoch",
      epoch: this.epoch.toString(),
      distributions: Object.fromEntries([...this.distributions].map(([id, env]) => [id, b64(env)])),
      records: [...this.records.values()].map((r) => ({
        memoryId: r.memoryId, slot: r.slot, commitment: r.commitment, epoch: r.epoch.toString(), epochId: r.epochId,
        envelope: b64(r.envelope),
      })),
    };
  }

  load({ epoch, distributions = {}, records }) {
    this.epoch = BigInt(epoch);
    for (const [id, env] of Object.entries(distributions)) this.distributions.set(id, unb64(env));
    this.records = new Map(records.map((r) => [r.memoryId, { ...r, epoch: BigInt(r.epoch), envelope: unb64(r.envelope) }]));
    this.manager = null; // never restored from disk: the next write starts a fresh epoch
    return this;
  }

  write({ slot, text, authority, sources, author }) {
    if (!this.manager) this.#rotate();
    const memoryId = hex(randomBytes(32));
    const salt = hex(randomBytes(16));
    const commitment = commitmentOf(slot, text, salt);
    const body = JSON.stringify({ v: 1, slot, text, salt, authority, sources, author, epoch: this.epoch.toString(), at: new Date().toISOString() });
    const { blob } = sealBatch({
      epochKey: this.manager.currentKey, context: contextOf(memoryId, commitment),
      batchIndex: this.batch++, data: new TextEncoder().encode(body),
    });
    const record = { memoryId, slot, commitment, epoch: this.epoch, epochId: this.current, envelope: blob };
    this.records.set(memoryId, record);
    return record;
  }

  #epochKey(epochId, keys) {
    let cache = this.opened.get(keys);
    if (!cache) this.opened.set(keys, (cache = new Map()));
    if (!cache.has(epochId)) {
      const envelope = this.distributions.get(epochId);
      if (!envelope) throw Object.assign(new Error("unknown epoch"), { code: "UNKNOWN_EPOCH" });
      cache.set(epochId, openEpochKey({ chainId: this.chainId, purpose: EPOCH_PURPOSE, envelope, keys }).key);
    }
    return cache.get(epochId);
  }

  read(memoryId, keys) {
    const rec = this.records.get(memoryId);
    if (!rec) return { ok: false, error: "UNKNOWN_MEMORY" };
    let body;
    try {
      const key = this.#epochKey(rec.epochId, keys);
      const opened = openBatch({ blob: rec.envelope, keys: () => key });
      // the context is authenticated: a blob written for another record cannot pass as this one
      if (opened.context !== contextOf(rec.memoryId, rec.commitment)) return { ok: false, error: "DECRYPTION_FAILED" };
      body = JSON.parse(new TextDecoder().decode(opened.data));
    } catch (e) {
      return { ok: false, error: isQoreSealError(e) || e.code ? e.code : e.message };
    }
    if (commitmentOf(body.slot, body.text, body.salt) !== rec.commitment || body.slot !== rec.slot) {
      return { ok: false, error: "COMMITMENT_MISMATCH" };
    }
    return { ok: true, memory: { ...body, memoryId, commitment: rec.commitment } };
  }

  readable(keys) {
    return [...this.records.keys()].reverse().map((id) => this.read(id, keys)).filter((r) => r.ok).map((r) => r.memory);
  }
}
