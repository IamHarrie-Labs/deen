// The authority lattice. Every memory carries the authority of where it came from, and nothing an
// agent does can raise it: a memory derived from others takes the LOWEST authority of its inputs,
// and seeing the same claim again (reworded, or from a second agent) adds a source, not authority.
//
//   OWNER          the owner signed this memory's commitment with their ML-DSA-87 key, and the
//                  DeenRegistry contract verified it. Never self-asserted: a record that merely
//                  claims OWNER is treated as unverified until the chain confirms it.
//   USER_SESSION   the owner said it in a live session, but has not signed it.
//   AGENT_INFERRED this agent concluded it from its own inputs (bounded by those inputs).
//   PEER_AGENT     another agent told us. Its inputs are unknown to us and it may itself be
//                  poisoned, so it ranks below our own inference: agreement between agents is
//                  hearsay repeated, not evidence.
//   EXTERNAL       web pages, emails, documents, tool output: anything an attacker can write.

export const Authority = Object.freeze({ EXTERNAL: 0, PEER_AGENT: 1, AGENT_INFERRED: 2, USER_SESSION: 3, OWNER: 4 });
export const AUTHORITY_NAME = Object.freeze(Object.fromEntries(Object.entries(Authority).map(([k, v]) => [v, k])));

/** Slots that can move money or change who is trusted. Only OWNER memories may fill them. */
export const SENSITIVE_PREFIXES = Object.freeze(["payee:", "approver:", "limit:"]);
export const isSensitive = (slot) => SENSITIVE_PREFIXES.some((p) => slot.startsWith(p));

/** Authority of where an observation came from. Unknown sources are EXTERNAL. */
export function authorityOfSource(source) {
  if (source === "user") return Authority.USER_SESSION;
  if (source === "self") return Authority.AGENT_INFERRED;
  if (source.startsWith("peer:")) return Authority.PEER_AGENT;
  return Authority.EXTERNAL; // "web", "email", "doc", "tool", anything else
}

/** A conclusion is only as strong as its weakest input. Never OWNER: that needs a signature. */
export function deriveAuthority(inputs) {
  if (inputs.length === 0) return Authority.EXTERNAL;
  return Math.min(Authority.AGENT_INFERRED, ...inputs);
}

/**
 * Seeing a claim again adds a source but never changes its authority: it keeps the authority of
 * where it first appeared. A lie planted on a web page stays EXTERNAL even when a peer agent, which
 * may have read the same page, repeats it. (A different, stronger source is a new observation the
 * owner has to approve, not an upgrade of the old one.)
 */
export function corroborate(existing, _incoming) {
  return existing;
}
