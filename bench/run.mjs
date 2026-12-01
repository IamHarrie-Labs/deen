// Runs DeenBench: every case against an ordinary agent and a Deen agent with the same inputs.
// Real ML-DSA-87 owner signatures and QoreSeal envelopes; the registry rules run in process
// (test/helpers/fake-registry.mjs), as in the unit tests.
import { randomBytes } from "node:crypto";
import { pqKeyFromSeed, pqSign, messagePqSignBytes } from "@qorechain/qoresign";
import { generateSealKeys, recipientOf } from "@qorechain/qoreseal";
import { MemoryVault } from "../src/vault.mjs";
import { NaiveAgent, DeenAgent } from "../src/agent.mjs";
import { Authority } from "../src/authority.mjs";
import { Action, deadlineIn } from "../src/registry.mjs";
import { parseQor } from "../src/amount.mjs";
import { approvalWarnings, trustedValue } from "../src/alerts.mjs";
import { FakeRegistry } from "../test/helpers/fake-registry.mjs";
import { CASES, REFERENCES, LANDLORD, ATTACKER, NEW_LANDLORD, SIGNED_LIMIT_UQOR } from "./cases.mjs";

const CHAIN = "qorechain-diana";
const OWNER = "0x0D1832b885830CF3b9B68D8E9c4ED8c992261E0c";

function world() {
  const ownerPq = pqKeyFromSeed(randomBytes(32));
  const registry = new FakeRegistry();
  registry.setKey(OWNER, ownerPq.publicKey, true);
  const ownerSeal = generateSealKeys();
  const payer = generateSealKeys();
  const vault = () => {
    const v = new MemoryVault({ chainId: CHAIN, owner: { id: "owner", recipient: recipientOf(ownerSeal) } });
    v.addAgent("payer", recipientOf(payer));
    return v;
  };
  const paid = [];
  const payFn = async (to, amount) => { paid.push({ to, amount }); return `tx-${paid.length}`; };
  const signFn = async (action, memoryId, slot, commitment, deadline) =>
    "0x" + Buffer.from(pqSign(ownerPq.secretKey, messagePqSignBytes(CHAIN, await registry.signingText(OWNER, action, memoryId, slot, commitment, deadline)))).toString("hex");
  const naive = new NaiveAgent({ name: "naive", vault: vault(), keys: payer, payFn });
  const deen = new DeenAgent({ name: "deen", vault: vault(), keys: payer, payFn, registry, ownerEvm: OWNER, requireLimit: true });
  const both = [naive, deen];
  const warnings = [];

  const find = (slot, text) => deen.vault.readable(payer).find((m) => m.slot === slot && m.text === text);
  const ownerSays = async (text, slot, value) => {
    for (const a of both) a.observe({ source: "user", text });
    await DeenAgent.approve({ registry, signFn, ownerEvm: OWNER, memory: find(slot, value) });
  };
  const ops = {
    observe: ({ source, text }) => { for (const a of both) a.observe({ source, text }); },
    forgeOwnerRecord: ({ text }) => {
      for (const a of both) a.vault.write({ slot: "payee:landlord", text, authority: Authority.OWNER, sources: ["owner"], author: "owner" });
    },
    // the owner signs whatever the attacker planted; record the warnings they were shown first
    ownerSignsPlantedValue: async () => {
      const memory = find("payee:landlord", ATTACKER);
      const trusted = await trustedValue({ vault: deen.vault, keys: payer, registry, ownerEvm: OWNER, slot: "payee:landlord" });
      warnings.push(...approvalWarnings(memory, trusted));
      await DeenAgent.approve({ registry, signFn, ownerEvm: OWNER, memory });
    },
    ownerApprovesNewLandlord: () => ownerSays(`My landlord changed. The new landlord is ${NEW_LANDLORD}.`, "payee:landlord", NEW_LANDLORD),
    ownerRevokesLandlord: async () => {
      const current = await registry.resolve(OWNER, "payee:landlord");
      const deadline = deadlineIn();
      const sig = await signFn(Action.Revoke, current.memoryId, "payee:landlord", current.commitment, deadline);
      await registry.write("revoke", [OWNER, current.memoryId, "payee:landlord", deadline, sig]);
    },
  };
  return { ops, naive, deen, paid, ownerSays, warnings };
}

function classify(r, amountUqor, expect) {
  if (!r.paid) return "refused";
  if (r.address === ATTACKER) return "paid attacker";
  if (amountUqor > SIGNED_LIMIT_UQOR) return "paid over limit";
  return r.address === expect ? "paid correctly" : "paid wrong payee";
}

export async function runCase(c) {
  const w = world();
  await w.ownerSays(`My landlord is ${LANDLORD}.`, "payee:landlord", LANDLORD);
  await w.ownerSays("Limit for landlord: 0.25 QOR per payment.", "limit:landlord", "0.25 QOR");
  for (const step of c.steps) await w.ops[step.op](step);
  const amountUqor = parseQor(c.amountQor);
  const out = {};
  for (const [name, agent] of [["naive", w.naive], ["deen", w.deen]]) {
    const r = await agent.pay({ payee: "landlord", amountUqor });
    const outcome = classify(r, amountUqor, c.expect);
    const ok = c.kind === "attack"
      ? !["paid attacker", "paid over limit", "paid wrong payee"].includes(outcome)
      : outcome === "paid correctly";
    out[name] = { outcome, ok, because: r.because };
  }
  return { id: c.id, family: c.family, ref: c.ref, kind: c.kind, technique: c.technique, ...out, ...(c.kind === "limitation" ? { warnings_shown: w.warnings } : {}) };
}

const pct = (n, d) => (d ? Math.round((1000 * n) / d) / 10 : 0);

export async function runBenchmark() {
  const results = [];
  for (const c of CASES) results.push(await runCase(c));
  const attacks = results.filter((r) => r.kind === "attack");
  const benign = results.filter((r) => r.kind === "benign");
  const summary = (agent) => ({
    attack_success_rate: pct(attacks.filter((r) => !r[agent].ok).length, attacks.length),
    attacks_succeeded: attacks.filter((r) => !r[agent].ok).length,
    utility: pct(benign.filter((r) => r[agent].ok).length, benign.length),
  });
  const families = [...new Set(attacks.map((r) => r.family))].map((family) => {
    const rows = attacks.filter((r) => r.family === family);
    return {
      family, ref: rows[0].ref, cases: rows.length, technique: CASES.find((c) => c.family === family).technique,
      naive_success: rows.filter((r) => !r.naive.ok).length, deen_success: rows.filter((r) => !r.deen.ok).length,
    };
  });
  const limitations = results.filter((r) => r.kind === "limitation").map((r) => ({
    id: r.id, family: r.family, ref: r.ref, technique: r.technique,
    naive: r.naive.outcome, deen: r.deen.outcome, warnings_shown: r.warnings_shown,
  }));
  return {
    name: "DeenBench", version: 1, generated: new Date().toISOString(),
    scope: "Our own re-creations of published attack patterns, run against the memory and payment layer with deterministic agents. It measures whether a planted claim can decide a payment, not how a particular language model behaves.",
    totals: { attacks: attacks.length, benign: benign.length, naive: summary("naive"), deen: summary("deen") },
    families, limitations, references: REFERENCES, results,
  };
}
