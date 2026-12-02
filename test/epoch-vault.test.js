// EpochVault: the vault for many agents. The attack tests in runtime.test.js already run against it;
// these check what it is for (size that does not grow with the agent count) and that it survives a
// reload without ever writing an epoch key to disk.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { generateSealKeys, recipientOf } from "@qorechain/qoreseal";
import { MemoryVault } from "../src/vault.mjs";
import { EpochVault } from "../src/epoch-vault.mjs";
import { Authority } from "../src/authority.mjs";

const CHAIN = "qorechain-diana";
const owner = generateSealKeys();
const agents = Array.from({ length: 12 }, () => generateSealKeys());
const memo = { slot: "note:general", text: "The landlord prefers payment on the 1st.", authority: Authority.USER_SESSION, sources: ["user"], author: "owner" };

function build(Vault, n) {
  const v = new Vault({ chainId: CHAIN, owner: { id: "owner", recipient: recipientOf(owner) } });
  agents.slice(0, n).forEach((k, i) => v.addAgent(`agent${i}`, recipientOf(k)));
  return v;
}

describe("EpochVault", () => {
  it("a memory costs the same bytes with 1 agent or 12, while MemoryVault grows by one entry per agent", () => {
    const size = (Vault, n) => build(Vault, n).write(memo).envelope.length;
    // the sealed body carries the epoch number ("1" vs "12"), so allow that one digit
    assert.ok(Math.abs(size(EpochVault, 12) - size(EpochVault, 1)) <= 1);
    assert.ok(Math.abs(size(MemoryVault, 12) - size(MemoryVault, 1) - 11 * 1664) <= 1);
    assert.ok(size(EpochVault, 12) < size(MemoryVault, 12) / 50);
  });

  it("anchors the same agent-set root as MemoryVault for the same agents", () => {
    assert.equal(build(EpochVault, 5).agentSetRoot(), build(MemoryVault, 5).agentSetRoot());
  });

  it("every reader of the epoch opens the memory; a stranger cannot", () => {
    const v = build(EpochVault, 3);
    const { memoryId } = v.write(memo);
    for (const k of [owner, ...agents.slice(0, 3)]) assert.equal(v.read(memoryId, k).memory.text, memo.text);
    assert.equal(v.read(memoryId, generateSealKeys()).error, "NOT_A_RECIPIENT");
  });

  it("survives a reload: old epochs stay readable, epoch keys are not on disk, new writes start a new epoch", () => {
    const v = build(EpochVault, 2);
    const first = v.write(memo);
    const json = JSON.parse(JSON.stringify(v.toJSON()));
    assert.doesNotMatch(JSON.stringify(json), /landlord prefers/);
    const again = build(EpochVault, 2).load(json);
    assert.equal(again.read(first.memoryId, agents[0]).memory.text, memo.text);
    const second = again.write({ ...memo, text: "second" });
    assert.notEqual(second.epochId, first.epochId);
    assert.equal(again.read(second.memoryId, agents[1]).memory.text, "second");
  });

  it("an agent added later cannot read memories sealed before it joined", () => {
    const v = build(EpochVault, 1);
    const { memoryId } = v.write(memo);
    const late = generateSealKeys();
    v.addAgent("late", recipientOf(late));
    assert.equal(v.read(memoryId, late).error, "NOT_A_RECIPIENT");
    assert.equal(v.read(v.write(memo).memoryId, late).ok, true);
  });
});
