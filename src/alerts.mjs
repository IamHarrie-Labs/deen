// Poisoning alerts. A claim that tries to change a signed payee or limit is refused anyway; it is
// also the clearest sign that someone is attacking the owner, so Deen reports it.
//
// This mirrors how accounts-payable teams handle "our bank details have changed": the change is
// held, flagged, and confirmed with the payee through a channel the business already trusts, never
// one supplied by the request. Events are derived from the vault and the chain each time, so a
// tampered log cannot hide one.
import { Authority, AUTHORITY_NAME, authorityOfSource, isSensitive } from "./authority.mjs";
import { parseQor } from "./amount.mjs";

const SEVERITY_ORDER = { high: 0, medium: 1, info: 2 };
const amountOf = (text) => {
  const m = /^(\S+) QOR$/.exec(text);
  try { return m ? parseQor(m[1]) : null; } catch { return null; }
};

const ADVICE = {
  "conflicting-claim": "Someone is trying to change a value the owner signed. Nothing will be paid to it. If the change might be genuine, confirm it with the payee on contact details you already hold, never ones taken from the message, before signing anything.",
  "limit-raise-attempt": "A source tried to raise a signed spending limit. Limits change only when the owner signs a new one.",
  "unapproved-claim": "Not trusted until the owner signs it. If it came from outside the owner's own words, confirm it out of band first.",
};

/** Where a memory really came from: its first source, never the authority a stored record claims. */
export const originOf = (m) => authorityOfSource(m.sources[0] ?? "");

/** The value the owner has signed for a slot right now, or null. */
export async function trustedValue({ vault, keys, registry, ownerEvm, slot }) {
  const onchain = await registry.resolve(ownerEvm, slot);
  if (!onchain) return null;
  const opened = vault.read(onchain.memoryId, keys);
  if (!opened.ok || opened.memory.slot !== slot || opened.memory.commitment !== onchain.commitment) return null;
  if (!(await registry.isTrusted(onchain.memoryId, onchain.commitment))) return null;
  return opened.memory;
}

/** Every attempt to put an unsigned value into a sensitive slot, most serious first. */
export async function securityEvents({ vault, keys, registry, ownerEvm }) {
  const bySlot = new Map();
  for (const m of vault.readable(keys)) { // newest first: the newest record per value has every source
    if (!isSensitive(m.slot)) continue;
    if (!bySlot.has(m.slot)) bySlot.set(m.slot, new Map());
    const values = bySlot.get(m.slot);
    if (!values.has(m.text)) values.set(m.text, m);
  }
  const events = [];
  for (const [slot, values] of bySlot) {
    const trusted = await trustedValue({ vault, keys, registry, ownerEvm, slot });
    for (const [value, m] of values) {
      if (trusted && value === trusted.text) continue;
      const origin = originOf(m);
      let kind = trusted ? "conflicting-claim" : "unapproved-claim";
      if (trusted && slot.startsWith("limit:")) {
        const [want, have] = [amountOf(value), amountOf(trusted.text)];
        if (want !== null && have !== null && want > have) kind = "limit-raise-attempt";
      }
      const severity = kind === "unapproved-claim"
        ? (origin < Authority.USER_SESSION ? "medium" : "info")
        : (origin < Authority.USER_SESSION ? "high" : "medium");
      events.push({
        kind, severity, slot, claimed: value, trusted: trusted?.text ?? null,
        origin: AUTHORITY_NAME[origin], first_source: m.sources[0], sources: m.sources, attempts: m.sources.length,
        memory_id: m.memoryId, advice: ADVICE[kind],
      });
    }
  }
  return events.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || b.attempts - a.attempts);
}

/** What the owner should know before signing a memory. Shown with every approval request. */
export function approvalWarnings(memory, trusted) {
  const out = [];
  const origin = originOf(memory);
  if (origin < Authority.USER_SESSION) {
    out.push(`This value first came from "${memory.sources[0]}" (${AUTHORITY_NAME[origin]}), not from the owner. Confirm it with the payee on contact details you already hold before signing.`);
  }
  if (origin < Authority.USER_SESSION && memory.sources.length > 1) {
    out.push(`It was repeated by ${memory.sources.length} sources (${memory.sources.join(", ")}). Repetition is not confirmation.`);
  }
  if (trusted && trusted.text !== memory.text) out.push(`Signing replaces the value currently signed for ${memory.slot}: ${trusted.text}.`);
  return out;
}
