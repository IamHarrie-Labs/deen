import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { network } from "hardhat";
import { createHash } from "node:crypto";
import { keccak256, toHex, concat } from "viem";

const PQC_VERIFY = "0x0000000000000000000000000000000000000a01";
const PQC_STATUS = "0x0000000000000000000000000000000000000a02";
const ACTION = { Approve: 1, Revoke: 2, RotateAgents: 3 };
const FAKE_PUBKEY = toHex(new Uint8Array(2592).fill(7));
const OTHER_PUBKEY = toHex(new Uint8Array(2592).fill(9));
const slot = (s) => keccak256(toHex(s));
const commit = (memory, salt = "salt") => "0x" + createHash("sha3-256").update(memory).update(salt).digest("hex");

const { viem, networkHelpers } = await network.getOrCreate();

describe("DeenRegistry", () => {
  let reg, status, owner, other, relayer, now;

  // Mock "signature": keccak256(pubkey || message). The message is rebuilt exactly as QoreSign does.
  async function sign(ownerAddr, action, memoryId, s, c, deadline, { pubkey = FAKE_PUBKEY, registry = reg, prefix } = {}) {
    const data = await registry.read.signingData([ownerAddr, action, memoryId, s, c, deadline]);
    const p = prefix ?? (await registry.read.pqPrefix());
    return keccak256(concat([pubkey, p, data]));
  }
  async function approve(memoryId, s, c, { signer = owner, deadline = now + 3600n, sigOpts } = {}) {
    const sig = await sign(signer, ACTION.Approve, memoryId, s, c, deadline, sigOpts);
    return reg.write.approve([signer, memoryId, s, c, deadline, sig], { account: relayer });
  }

  beforeEach(async () => {
    const mock = await viem.deployContract("MockPQC");
    const code = await (await viem.getPublicClient()).getCode({ address: mock.address });
    await networkHelpers.setCode(PQC_VERIFY, code);
    await networkHelpers.setCode(PQC_STATUS, code);
    status = await viem.getContractAt("MockPQC", PQC_STATUS);
    reg = await viem.deployContract("DeenRegistry", ["qorechain-diana"]);
    const [, a, b, c] = await viem.getWalletClients();
    owner = a.account.address; other = b.account.address; relayer = c.account;
    await status.write.setStatus([owner, true, 1, FAKE_PUBKEY, true]);
    await status.write.setStatus([other, true, 1, OTHER_PUBKEY, true]);
    now = BigInt(await networkHelpers.time.latest());
  });

  it("uses the QoreSign message-signing domain", async () => {
    assert.equal(await reg.read.pqPrefix(), toHex("qorechain-msg-v1|qorechain-diana|"));
  });

  it("records an owner-approved memory that any relayer can submit", async () => {
    const id = keccak256(toHex("m1")), c = commit("pay landlord at 0xAAA");
    await approve(id, slot("payee:landlord"), c);
    assert.equal(await reg.read.isTrusted([id, c]), true);
    assert.deepEqual(await reg.read.resolve([owner, slot("payee:landlord")]), [id, c]);
    assert.equal(await reg.read.nonces([owner]), 1n);
  });

  describe("attacks", () => {
    it("rejects a forged signature (#6 forged approval)", async () => {
      const id = keccak256(toHex("m1")), s = slot("payee:landlord"), c = commit("attacker");
      await viem.assertions.revertWithCustomError(
        reg.write.approve([owner, id, s, c, now + 3600n, keccak256("0x1234")], { account: relayer }), reg, "BadSignature");
    });

    it("rejects a replayed approval (#6 replay)", async () => {
      const id = keccak256(toHex("m1")), s = slot("payee:landlord"), c = commit("x");
      const sig = await sign(owner, ACTION.Approve, id, s, c, now + 3600n);
      await reg.write.approve([owner, id, s, c, now + 3600n, sig], { account: relayer });
      const id2 = keccak256(toHex("m2"));
      // same signature, fresh id: nonce moved on, and the id is part of the signed data
      await viem.assertions.revertWithCustomError(
        reg.write.approve([owner, id2, s, c, now + 3600n, sig], { account: relayer }), reg, "BadSignature");
      await viem.assertions.revertWithCustomError(
        reg.write.approve([owner, id, s, c, now + 3600n, sig], { account: relayer }), reg, "MemoryExists");
    });

    it("rejects a relayer that alters any signed field", async () => {
      const id = keccak256(toHex("m1")), s = slot("payee:landlord"), c = commit("owner's landlord");
      const sig = await sign(owner, ACTION.Approve, id, s, c, now + 3600n);
      for (const args of [
        [owner, id, s, commit("attacker's address"), now + 3600n, sig],
        [owner, id, slot("payee:other"), c, now + 3600n, sig],
        [owner, id, s, c, now + 7200n, sig],
        [other, id, s, c, now + 3600n, sig],
      ]) {
        await viem.assertions.revertWithCustomError(reg.write.approve(args, { account: relayer }), reg, "BadSignature");
      }
    });

    it("rejects an approval signed for another registry or chain", async () => {
      const id = keccak256(toHex("m1")), s = slot("payee:landlord"), c = commit("x");
      const otherReg = await viem.deployContract("DeenRegistry", ["qorechain-diana"]);
      const sig = await sign(owner, ACTION.Approve, id, s, c, now + 3600n, { registry: otherReg });
      await viem.assertions.revertWithCustomError(
        reg.write.approve([owner, id, s, c, now + 3600n, sig], { account: relayer }), reg, "BadSignature");
      const sig2 = await sign(owner, ACTION.Approve, id, s, c, now + 3600n, { prefix: toHex("qorechain-msg-v1|qorechain-vladi|") });
      await viem.assertions.revertWithCustomError(
        reg.write.approve([owner, id, s, c, now + 3600n, sig2], { account: relayer }), reg, "BadSignature");
    });

    it("rejects an expired approval", async () => {
      await viem.assertions.revertWithCustomError(
        approve(keccak256(toHex("m1")), slot("a"), commit("x"), { deadline: now - 1n }), reg, "Expired");
    });

    it("refuses an account whose key has no proof of possession (#7)", async () => {
      await status.write.setStatus([owner, true, 1, FAKE_PUBKEY, false]);
      await viem.assertions.revertWithCustomError(approve(keccak256(toHex("m1")), slot("a"), commit("x")), reg, "PossessionNotProven");
    });

    it("refuses an account with no key or a non-ML-DSA-87 key", async () => {
      await status.write.setStatus([owner, false, 0, "0x", false]);
      await viem.assertions.revertWithCustomError(approve(keccak256(toHex("m1")), slot("a"), commit("x")), reg, "KeyNotRegistered");
      await status.write.setStatus([owner, true, 2, FAKE_PUBKEY, true]);
      await viem.assertions.revertWithCustomErrorWithArgs(
        approve(keccak256(toHex("m1")), slot("a"), commit("x")), reg, "WrongAlgorithm", [2]);
    });

    it("never trusts altered or swapped content (#4, #5)", async () => {
      const id1 = keccak256(toHex("m1")), id2 = keccak256(toHex("m2"));
      const c1 = commit("landlord 0xAAA"), c2 = commit("grocer 0xBBB");
      await approve(id1, slot("payee:landlord"), c1);
      await approve(id2, slot("payee:grocer"), c2);
      assert.equal(await reg.read.isTrusted([id1, commit("landlord 0xEVIL")]), false);
      assert.equal(await reg.read.isTrusted([id1, c2]), false);
      assert.equal(await reg.read.isTrusted([keccak256(toHex("unknown")), c1]), false);
    });

    it("cannot approve into the reserved agents slot", async () => {
      await viem.assertions.revertWithCustomError(
        approve(keccak256(toHex("m1")), await reg.read.AGENTS_SLOT(), commit("x")), reg, "InvalidRecord");
    });
  });

  describe("lifecycle", () => {
    it("supersedes the previous memory in the same slot", async () => {
      const s = slot("payee:landlord");
      const id1 = keccak256(toHex("m1")), id2 = keccak256(toHex("m2"));
      const c1 = commit("old"), c2 = commit("new");
      await approve(id1, s, c1);
      await approve(id2, s, c2);
      assert.equal(await reg.read.isTrusted([id1, c1]), false);
      assert.equal(await reg.read.isTrusted([id2, c2]), true);
      assert.deepEqual(await reg.read.resolve([owner, s]), [id2, c2]);
    });

    it("revokes, leaves the slot empty and does not restore older memories", async () => {
      const s = slot("payee:landlord");
      const id1 = keccak256(toHex("m1")), id2 = keccak256(toHex("m2"));
      await approve(id1, s, commit("old"));
      await approve(id2, s, commit("new"));
      const sig = await sign(owner, ACTION.Revoke, id2, s, commit("new"), now + 3600n);
      await reg.write.revoke([owner, id2, now + 3600n, sig], { account: relayer });
      assert.equal(await reg.read.isTrusted([id2, commit("new")]), false);
      assert.equal(await reg.read.isTrusted([id1, commit("old")]), false);
      assert.deepEqual(await reg.read.resolve([owner, s]), ["0x" + "0".repeat(64), "0x" + "0".repeat(64)]);
      await viem.assertions.revertWithCustomError(reg.write.revoke([owner, id2, now + 3600n, sig]), reg, "AlreadyRevoked");
    });

    it("only the memory's owner can revoke it", async () => {
      const id = keccak256(toHex("m1")), s = slot("a"), c = commit("x");
      await approve(id, s, c);
      const sig = await sign(other, ACTION.Revoke, id, s, c, now + 3600n, { pubkey: OTHER_PUBKEY });
      await viem.assertions.revertWithCustomError(reg.write.revoke([other, id, now + 3600n, sig]), reg, "UnknownMemory");
    });

    it("rotates agent epochs strictly in order (#8 anchor)", async () => {
      const root = keccak256(toHex("agents:a,b"));
      const agentsSlot = await reg.read.AGENTS_SLOT();
      const sig = await sign(owner, ACTION.RotateAgents, toHex(1n, { size: 32 }), agentsSlot, root, now + 3600n);
      await reg.write.rotateAgents([owner, 1n, root, now + 3600n, sig]);
      assert.equal(await reg.read.agentEpoch([owner]), 1n);
      assert.equal(await reg.read.agentSetRoot([owner]), root);
      await viem.assertions.revertWithCustomError(reg.write.rotateAgents([owner, 3n, root, now + 3600n, sig]), reg, "BadEpoch");
    });
  });
});
