// In-process stand-in for DeenRegistry used by the runtime unit tests. It applies the contract's
// rules (nonce, deadline, supersede, revoke) and verifies REAL ML-DSA-87 signatures over the same
// QoreSign message bytes, so the agent code is tested against genuine post-quantum signatures.
import { encodeAbiParameters, keccak256, toHex } from "viem";
import { pqVerify, messagePqSignBytes } from "@qorechain/qoresign";

const ZERO = "0x" + "0".repeat(64);
const TYPES = ["string", "uint256", "address", "address", "uint256", "uint256", "uint8", "bytes32", "bytes32", "bytes32"].map((type) => ({ type }));

export class FakeRegistry {
  constructor({ chainId = "qorechain-diana", evmChainId = 9800n, address = "0x00000000000000000000000000000000000de3e0" } = {}) {
    Object.assign(this, { chainId, evmChainId, address, keys: new Map(), nonces: new Map(), memories: new Map(), current: new Map(), epochs: new Map() });
  }
  /** keyStatus for an owner, like pqcKeyStatus: { pubkey, possessionProven } */
  setKey(owner, pubkey, possessionProven = true) { this.keys.set(owner.toLowerCase(), { pubkey, possessionProven }); }

  async signingData(owner, action, memoryId, slot, commitment, deadline) {
    const nonce = this.nonces.get(owner.toLowerCase()) ?? 0n;
    return encodeAbiParameters(TYPES, ["DEEN-v1", this.evmChainId, this.address, owner, nonce, deadline, action, memoryId, slot, commitment]);
  }
  async #authorize(owner, action, memoryId, slot, commitment, deadline, sig) {
    if (BigInt(Math.floor(Date.now() / 1000)) > deadline) throw new Error("Expired");
    const k = this.keys.get(owner.toLowerCase());
    if (!k) throw new Error("KeyNotRegistered");
    if (!k.possessionProven) throw new Error("PossessionNotProven");
    const data = await this.signingData(owner, action, memoryId, slot, commitment, deadline);
    const msg = messagePqSignBytes(this.chainId, Uint8Array.from(Buffer.from(data.slice(2), "hex")));
    if (!pqVerify(k.pubkey, msg, Uint8Array.from(Buffer.from(sig.slice(2), "hex")))) throw new Error("BadSignature");
    this.nonces.set(owner.toLowerCase(), (this.nonces.get(owner.toLowerCase()) ?? 0n) + 1n);
  }
  async write(fn, args) {
    if (fn === "approve") {
      const [owner, memoryId, slot, commitment, deadline, sig] = args;
      if (this.memories.has(memoryId)) throw new Error("MemoryExists");
      await this.#authorize(owner, 1, memoryId, slot, commitment, deadline, sig);
      const key = `${owner.toLowerCase()}|${slot}`;
      const prev = this.current.get(key);
      if (prev) this.memories.get(prev).supersededBy = memoryId;
      this.memories.set(memoryId, { owner, slot, commitment, revoked: false, supersededBy: null });
      this.current.set(key, memoryId);
    } else if (fn === "revoke") {
      const [owner, memoryId, deadline, sig] = args;
      const m = this.memories.get(memoryId);
      if (!m || m.owner.toLowerCase() !== owner.toLowerCase()) throw new Error("UnknownMemory");
      await this.#authorize(owner, 2, memoryId, m.slot, m.commitment, deadline, sig);
      m.revoked = true;
      const key = `${owner.toLowerCase()}|${m.slot}`;
      if (this.current.get(key) === memoryId) this.current.delete(key);
    } else if (fn === "rotateAgents") {
      const [owner, epoch, root, deadline, sig] = args;
      if (epoch !== (this.epochs.get(owner.toLowerCase())?.epoch ?? 0n) + 1n) throw new Error("BadEpoch");
      await this.#authorize(owner, 3, toHex(epoch, { size: 32 }), keccak256(toHex("deen:agents")), root, deadline, sig);
      this.epochs.set(owner.toLowerCase(), { epoch, root });
    } else throw new Error(`unknown ${fn}`);
    return { tx: "0xfake", gasUsed: 0n };
  }
  async resolve(owner, slot) {
    const id = this.current.get(`${owner.toLowerCase()}|${slot}`);
    return id ? { memoryId: id, commitment: this.memories.get(id).commitment } : null;
  }
  async isTrusted(memoryId, commitment) {
    const m = this.memories.get(memoryId);
    return !!m && !m.revoked && !m.supersededBy && m.commitment === commitment;
  }
}
export { ZERO };
