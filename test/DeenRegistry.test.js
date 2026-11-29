import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { network } from "hardhat";
import { keccak256, toHex, concat } from "viem";
import { approvalText } from "../src/registry.mjs";

const PQC_VERIFY = "0x0000000000000000000000000000000000000a01";
const PQC_STATUS = "0x0000000000000000000000000000000000000a02";
const ACTION = { Approve: 1, Revoke: 2, RotateAgents: 3 };
const FAKE_PUBKEY = toHex(new Uint8Array(2592).fill(7));
const OTHER_PUBKEY = toHex(new Uint8Array(2592).fill(9));
const LANDLORD = "payee:landlord";
const commit = (memory, salt = "salt") => "0x" + createHash("sha3-256").update(memory).update(salt).digest("hex");
const id = (s) => keccak256(toHex(s));

const { viem, networkHelpers } = await network.getOrCreate();

describe("DeenRegistry", () => {
  let reg, status, owner, other, relayer, now;

  // Mock "signature": keccak256(pubkey || message), message = prefix || approval text (as QoreX signs it).
  async function sign(ownerAddr, action, memoryId, slotName, c, deadline, { pubkey = FAKE_PUBKEY, registry = reg, prefix } = {}) {
    const text = await registry.read.signingText([ownerAddr, action, memoryId, slotName, c, deadline]);
    const p = prefix ?? (await registry.read.pqPrefix());
    return keccak256(concat([pubkey, p, toHex(text)]));
  }
  async function approve(memoryId, slotName, c, { signer = owner, deadline = now + 3600n, sigOpts } = {}) {
    const sig = await sign(signer, ACTION.Approve, memoryId, slotName, c, deadline, sigOpts);
    return reg.write.approve([signer, memoryId, slotName, c, deadline, sig], { account: relayer });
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

  it("builds the readable approval text byte for byte like the JS client", async () => {
    const memoryId = id("m1"), c = commit("x"), deadline = 1764432000n;
    const onchain = await reg.read.signingText([owner, ACTION.Approve, memoryId, LANDLORD, c, deadline]);
    const local = approvalText({ owner, action: ACTION.Approve, memoryId, slotName: LANDLORD, commitment: c, registry: reg.address, evmChainId: 31337, nonce: 0n, deadline });
    assert.equal(onchain, local);
    assert.match(onchain, /^Deen approval\naction: approve\nslot: payee:landlord\nmemory: 0x[0-9a-f]{64}\n/);
  });

  it("records an owner-approved memory that any relayer can submit", async () => {
    const c = commit("pay landlord at qor1...");
    await approve(id("m1"), LANDLORD, c);
    assert.equal(await reg.read.isTrusted([id("m1"), c]), true);
    assert.deepEqual(await reg.read.resolve([owner, LANDLORD]), [id("m1"), c]);
    assert.equal(await reg.read.nonces([owner]), 1n);
  });

  describe("attacks", () => {
    it("rejects a forged signature (#6 forged approval)", async () => {
      await viem.assertions.revertWithCustomError(
        reg.write.approve([owner, id("m1"), LANDLORD, commit("attacker"), now + 3600n, keccak256("0x1234")], { account: relayer }), reg, "BadSignature");
    });

    it("rejects a replayed approval (#6 replay)", async () => {
      const c = commit("x");
      const sig = await sign(owner, ACTION.Approve, id("m1"), LANDLORD, c, now + 3600n);
      await reg.write.approve([owner, id("m1"), LANDLORD, c, now + 3600n, sig], { account: relayer });
      await viem.assertions.revertWithCustomError(
        reg.write.approve([owner, id("m2"), LANDLORD, c, now + 3600n, sig], { account: relayer }), reg, "BadSignature");
      await viem.assertions.revertWithCustomError(
        reg.write.approve([owner, id("m1"), LANDLORD, c, now + 3600n, sig], { account: relayer }), reg, "MemoryExists");
    });

    it("rejects a relayer that alters any signed field", async () => {
      const c = commit("owner's landlord");
      const sig = await sign(owner, ACTION.Approve, id("m1"), LANDLORD, c, now + 3600n);
      for (const args of [
        [owner, id("m1"), LANDLORD, commit("attacker's address"), now + 3600n, sig],
        [owner, id("m1"), "payee:other", c, now + 3600n, sig],
        [owner, id("m1"), LANDLORD, c, now + 7200n, sig],
        [other, id("m1"), LANDLORD, c, now + 3600n, sig],
      ]) {
        await viem.assertions.revertWithCustomError(reg.write.approve(args, { account: relayer }), reg, "BadSignature");
      }
    });

    it("rejects a slot name that would add a line to the text the owner reads", async () => {
      for (const bad of ["payee:landlord\naction: revoke", "payee: landlord", "", "x".repeat(65)]) {
        await viem.assertions.revertWithCustomError(approve(id("m1"), bad, commit("x")), reg, "InvalidRecord");
      }
    });

    it("rejects an approval signed for another registry or chain", async () => {
      const c = commit("x");
      const otherReg = await viem.deployContract("DeenRegistry", ["qorechain-diana"]);
      const sig = await sign(owner, ACTION.Approve, id("m1"), LANDLORD, c, now + 3600n, { registry: otherReg });
      await viem.assertions.revertWithCustomError(
        reg.write.approve([owner, id("m1"), LANDLORD, c, now + 3600n, sig], { account: relayer }), reg, "BadSignature");
      const sig2 = await sign(owner, ACTION.Approve, id("m1"), LANDLORD, c, now + 3600n, { prefix: toHex("qorechain-msg-v1|qorechain-vladi|") });
      await viem.assertions.revertWithCustomError(
        reg.write.approve([owner, id("m1"), LANDLORD, c, now + 3600n, sig2], { account: relayer }), reg, "BadSignature");
    });

    it("rejects an expired approval", async () => {
      await viem.assertions.revertWithCustomError(approve(id("m1"), "a", commit("x"), { deadline: now - 1n }), reg, "Expired");
    });

    it("refuses an account whose key has no proof of possession (#7)", async () => {
      await status.write.setStatus([owner, true, 1, FAKE_PUBKEY, false]);
      await viem.assertions.revertWithCustomError(approve(id("m1"), "a", commit("x")), reg, "PossessionNotProven");
    });

    it("refuses an account with no key or a non-ML-DSA-87 key", async () => {
      await status.write.setStatus([owner, false, 0, "0x", false]);
      await viem.assertions.revertWithCustomError(approve(id("m1"), "a", commit("x")), reg, "KeyNotRegistered");
      await status.write.setStatus([owner, true, 2, FAKE_PUBKEY, true]);
      await viem.assertions.revertWithCustomErrorWithArgs(approve(id("m1"), "a", commit("x")), reg, "WrongAlgorithm", [2]);
    });

    it("never trusts altered or swapped content (#4, #5)", async () => {
      const c1 = commit("landlord qor1aaa"), c2 = commit("grocer qor1bbb");
      await approve(id("m1"), LANDLORD, c1);
      await approve(id("m2"), "payee:grocer", c2);
      assert.equal(await reg.read.isTrusted([id("m1"), commit("landlord qor1evil")]), false);
      assert.equal(await reg.read.isTrusted([id("m1"), c2]), false);
      assert.equal(await reg.read.isTrusted([id("unknown"), c1]), false);
    });

    it("cannot approve into the reserved agents slot", async () => {
      await viem.assertions.revertWithCustomError(approve(id("m1"), "deen:agents", commit("x")), reg, "InvalidRecord");
    });
  });

  describe("lifecycle", () => {
    it("supersedes the previous memory in the same slot", async () => {
      const c1 = commit("old"), c2 = commit("new");
      await approve(id("m1"), LANDLORD, c1);
      await approve(id("m2"), LANDLORD, c2);
      assert.equal(await reg.read.isTrusted([id("m1"), c1]), false);
      assert.equal(await reg.read.isTrusted([id("m2"), c2]), true);
      assert.deepEqual(await reg.read.resolve([owner, LANDLORD]), [id("m2"), c2]);
    });

    it("revokes, leaves the slot empty and does not restore older memories", async () => {
      await approve(id("m1"), LANDLORD, commit("old"));
      await approve(id("m2"), LANDLORD, commit("new"));
      const sig = await sign(owner, ACTION.Revoke, id("m2"), LANDLORD, commit("new"), now + 3600n);
      await reg.write.revoke([owner, id("m2"), LANDLORD, now + 3600n, sig], { account: relayer });
      assert.equal(await reg.read.isTrusted([id("m2"), commit("new")]), false);
      assert.equal(await reg.read.isTrusted([id("m1"), commit("old")]), false);
      assert.deepEqual(await reg.read.resolve([owner, LANDLORD]), ["0x" + "0".repeat(64), "0x" + "0".repeat(64)]);
      await viem.assertions.revertWithCustomError(reg.write.revoke([owner, id("m2"), LANDLORD, now + 3600n, sig]), reg, "AlreadyRevoked");
    });

    it("only the memory's owner can revoke it", async () => {
      const c = commit("x");
      await approve(id("m1"), "a", c);
      const sig = await sign(other, ACTION.Revoke, id("m1"), "a", c, now + 3600n, { pubkey: OTHER_PUBKEY });
      await viem.assertions.revertWithCustomError(reg.write.revoke([other, id("m1"), "a", now + 3600n, sig]), reg, "UnknownMemory");
    });

    it("rotates agent epochs strictly in order (#8 anchor)", async () => {
      const root = keccak256(toHex("agents:a,b"));
      const sig = await sign(owner, ACTION.RotateAgents, toHex(1n, { size: 32 }), "deen:agents", root, now + 3600n);
      await reg.write.rotateAgents([owner, 1n, root, now + 3600n, sig]);
      assert.equal(await reg.read.agentEpoch([owner]), 1n);
      assert.equal(await reg.read.agentSetRoot([owner]), root);
      await viem.assertions.revertWithCustomError(reg.write.rotateAgents([owner, 3n, root, now + 3600n, sig]), reg, "BadEpoch");
    });
  });
});
