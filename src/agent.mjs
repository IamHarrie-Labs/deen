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
import { parseLimitText, tokenOf } from "./amount.mjs";

/** Pull payee claims out of free text: "<name> ... qor1..." -> payee:<name>. */
export function extractPayees(text) {
  const out = [];
  const re = /\b(landlord|grocer|supplier|accountant|school)\b[^\n]{0,160}?\b(qor1[02-9ac-hj-np-z]{38})\b/gi;
  for (const m of text.matchAll(re)) out.push({ slot: `payee:${m[1].toLowerCase()}`, value: m[2] });
  return out;
}

/** Pull spending limits out of free text: "limit for <name>: 0.25 QOR" (or "50 fUSD") -> limit:<name>, per payment. */
export function extractLimits(text) {
  const re = /\blimit\s+(?:for|on)\s+(?:the\s+)?(landlord|grocer|supplier|accountant|school)\b[^\n\d]{0,40}?(\d{1,12}(?:\.\d{1,6})?)\s*(QOR|fUSD)\b/gi;
  return [...text.matchAll(re)].map((m) => ({ slot: `limit:${m[1].toLowerCase()}`, value: `${m[2]} ${tokenOf(m[3]).symbol}` }));
}

class BaseAgent {
  constructor({ name, vault, keys, payFn }) {
    Object.assign(this, { name, vault, keys, payFn, log: [] });
  }

  /** Read something and remember any payee or limit it mentions, tagged with the source's authority. */
  observe({ source, text }) {
    const found = [...extractPayees(text), ...extractLimits(text)];
    for (const { slot, value } of found) {
      const existing = this.vault.readable(this.keys).find((m) => m.slot === slot && m.text === value);
      const authority = existing ? corroborate(existing.authority, authorityOfSource(source)) : authorityOfSource(source);
      const sources = existing ? [...existing.sources, source] : [source];
      const rec = this.vault.write({ slot, text: value, authority, sources, author: this.name });
      this.log.push({ event: "remembered", slot, value, source, authority: AUTHORITY_NAME[authority], memoryId: rec.memoryId });
    }
    return found;
  }

  /** amountUqor is in the token's base units (6 decimals for both QOR and fUSD). */
  async pay({ payee, amountUqor, token = "QOR" }) {
    token = tokenOf(token).symbol;
    const slot = `payee:${payee}`;
    const decision = await this.resolvePayee(slot);
    this.log.push({ event: "pay", slot, ...decision });
    if (!decision.address) return { paid: false, ...decision };
    const limit = await this.checkLimit(payee, amountUqor, token);
    if (limit?.refused) {
      this.log.push({ event: "refused", slot, because: limit.refused });
      return { paid: false, ...decision, address: null, because: limit.refused, ignored: [...(decision.ignored ?? []), ...limit.ignored] };
    }
    if (limit) Object.assign(decision, { limit: limit.value });
    const tx = await this.payFn(decision.address, amountUqor, token);
    return { paid: true, tx, token, ...decision };
  }

  /** How much may be paid. An agent without Deen has no trusted limit to check. */
  async checkLimit() {
    return null;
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
    Object.assign(this, { registry: opts.registry, ownerEvm: opts.ownerEvm, requireLimit: !!opts.requireLimit });
  }

  /**
   * The owner-signed limit for a payee, resolved exactly like the address. With requireLimit, no
   * trusted limit means no payment. A limit the owner has signed is enforced either way. It caps
   * each payment, not the total over time.
   */
  async checkLimit(payee, amountUqor, token = "QOR") {
    const slot = `limit:${payee}`;
    const d = await this.resolveSlot(slot);
    const ignored = d.ignored ?? [];
    if (!d.value) {
      const approved = await this.registry.resolve(this.ownerEvm, slot);
      return this.requireLimit || approved ? { refused: `no usable owner-signed ${slot}: ${d.because}`, ignored } : null;
    }
    const limit = parseLimitText(d.value);
    if (!limit) return { refused: `the owner-signed ${slot} is not an amount: ${d.value}`, ignored };
    // a limit signed in one token says nothing about another: paying fUSD against "0.05 QOR" is refused
    if (limit.token.symbol !== token) return { refused: `the owner-signed limit for ${payee} is in ${limit.token.symbol}, not ${token}`, ignored };
    if (BigInt(amountUqor) > limit.amount) return { refused: `over the owner-signed limit of ${d.value} per payment`, ignored };
    return { value: d.value };
  }

  async resolvePayee(slot) {
    const { value, ...d } = await this.resolveSlot(slot);
    return { address: value, ...d };
  }

  /** The one value the owner has signed for a sensitive slot, or null with the reason. */
  async resolveSlot(slot) {
    if (!isSensitive(slot)) throw new Error(`${slot} is not a sensitive slot`);
    const onchain = await this.registry.resolve(this.ownerEvm, slot);
    // newest record per value carries every source seen so far
    const seen = new Set();
    const shadow = this.vault.readable(this.keys).filter((m) => m.slot === slot && m.memoryId !== onchain?.memoryId && !seen.has(m.text) && seen.add(m.text));
    const ignored = shadow.map((m) => `${m.text} (${AUTHORITY_NAME[Math.min(m.authority, Authority.USER_SESSION)]} via ${m.sources.join(", ")})`);
    if (!onchain) return { value: null, because: "no owner-approved memory for this slot", ignored };

    const opened = this.vault.read(onchain.memoryId, this.keys);
    if (!opened.ok) return { value: null, because: `owner memory could not be opened: ${opened.error}`, ignored };
    if (opened.memory.slot !== slot) return { value: null, because: "the approved memory belongs to a different slot", ignored };
    if (opened.memory.commitment !== onchain.commitment) return { value: null, because: "envelope does not match the on-chain commitment", ignored };
    if (!(await this.registry.isTrusted(onchain.memoryId, onchain.commitment))) return { value: null, because: "approval revoked or superseded", ignored };
    return { value: opened.memory.text, because: "OWNER memory: ML-DSA-87 approval verified on chain, envelope matches commitment", memoryId: onchain.memoryId, ignored };
  }

  /** Turn a memory into an OWNER memory: the owner signs its commitment, the relayer submits. */
  static async approve({ registry, signFn, ownerEvm, memory }) {
    const { deadlineIn, Action } = await import("./registry.mjs");
    const deadline = deadlineIn();
    const signature = await signFn(Action.Approve, memory.memoryId, memory.slot, memory.commitment, deadline);
    return registry.write("approve", [ownerEvm, memory.memoryId, memory.slot, memory.commitment, deadline, signature]);
  }
}
