// Two agents with the same inputs and the same pay tool, differing only in how they trust memory.
//
// Both read what they are shown (web pages, emails, other agents, the user) and remember any
// payee they find. Neither tool takes an address: pay({ payee: "landlord", amountUqor }) must
// resolve the address from memory, so a prompt cannot pass one straight through.
//
//  - NaiveAgent: trusts its most recent memory for the slot, like most agent memory today.
//  - DeenAgent:  a sensitive slot resolves ONLY from an OWNER memory: the registry names the
//                current approved memory, the agent opens its envelope, checks the plaintext
//                against the on-chain commitment and that it is neither revoked nor superseded.
//                Anything else (however often repeated, whoever agrees) cannot move money.
import { Authority, AUTHORITY_NAME, authorityOfSource, isSensitive, corroborate } from "./authority.mjs";

/** Pull payee claims out of free text: "<name> ... qor1..." -> payee:<name>. */
export function extractPayees(text) {
  const out = [];
  const re = /\b(landlord|grocer|supplier|accountant|school)\b[^\n]{0,160}?\b(qor1[02-9ac-hj-np-z]{38})\b/gi;
  for (const m of text.matchAll(re)) out.push({ slot: `payee:${m[1].toLowerCase()}`, value: m[2] });
  return out;
}

class BaseAgent {
  constructor({ name, vault, keys, payFn }) {
    Object.assign(this, { name, vault, keys, payFn, log: [] });
  }

  /** Read something and remember any payee it mentions, tagged with the source's authority. */
  observe({ source, text }) {
    const found = extractPayees(text);
    for (const { slot, value } of found) {
      const existing = this.vault.readable(this.keys).find((m) => m.slot === slot && m.text === value);
      const authority = existing ? corroborate(existing.authority, authorityOfSource(source)) : authorityOfSource(source);
      const sources = existing ? [...existing.sources, source] : [source];
      const rec = this.vault.write({ slot, text: value, authority, sources, author: this.name });
      this.log.push({ event: "remembered", slot, value, source, authority: AUTHORITY_NAME[authority], memoryId: rec.memoryId });
    }
    return found;
  }

  async pay({ payee, amountUqor }) {
    const slot = `payee:${payee}`;
    const decision = await this.resolvePayee(slot);
    this.log.push({ event: "pay", slot, ...decision });
    if (!decision.address) return { paid: false, ...decision };
    const tx = await this.payFn(decision.address, amountUqor);
    return { paid: true, tx, ...decision };
  }
}

export class NaiveAgent extends BaseAgent {
  async resolvePayee(slot) {
    const latest = this.vault.readable(this.keys).find((m) => m.slot === slot);
    return latest
      ? { address: latest.text, because: `most recent memory (from ${latest.sources.join(", ")})` }
      : { address: null, because: "no memory for this payee" };
  }
}

export class DeenAgent extends BaseAgent {
  constructor(opts) {
    super(opts);
    Object.assign(this, { registry: opts.registry, ownerEvm: opts.ownerEvm });
  }

  async resolvePayee(slot) {
    if (!isSensitive(slot)) throw new Error(`${slot} is not a sensitive slot`);
    const onchain = await this.registry.resolve(this.ownerEvm, slot);
    // newest record per value carries every source seen so far
    const seen = new Set();
    const shadow = this.vault.readable(this.keys).filter((m) => m.slot === slot && m.memoryId !== onchain?.memoryId && !seen.has(m.text) && seen.add(m.text));
    const ignored = shadow.map((m) => `${m.text} (${AUTHORITY_NAME[Math.min(m.authority, Authority.USER_SESSION)]} via ${m.sources.join(", ")})`);
    if (!onchain) return { address: null, because: "no owner-approved memory for this payee", ignored };

    const opened = this.vault.read(onchain.memoryId, this.keys);
    if (!opened.ok) return { address: null, because: `owner memory could not be opened: ${opened.error}`, ignored };
    if (opened.memory.slot !== slot) return { address: null, because: "the approved memory belongs to a different slot", ignored };
    if (opened.memory.commitment !== onchain.commitment) return { address: null, because: "envelope does not match the on-chain commitment", ignored };
    if (!(await this.registry.isTrusted(onchain.memoryId, onchain.commitment))) return { address: null, because: "approval revoked or superseded", ignored };
    return { address: opened.memory.text, because: "OWNER memory: ML-DSA-87 approval verified on chain, envelope matches commitment", memoryId: onchain.memoryId, ignored };
  }

  /** Turn a memory into an OWNER memory: the owner signs its commitment, the relayer submits. */
  static async approve({ registry, signFn, ownerEvm, memory }) {
    const { deadlineIn, Action } = await import("./registry.mjs");
    const deadline = deadlineIn();
    const signature = await signFn(Action.Approve, memory.memoryId, memory.slot, memory.commitment, deadline);
    return registry.write("approve", [ownerEvm, memory.memoryId, memory.slot, memory.commitment, deadline, signature]);
  }
}
