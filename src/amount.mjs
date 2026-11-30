// QOR amounts, integer maths only: 1 QOR = 1,000,000 uqor.

/** "0.25" -> 250000n uqor. At most 6 decimals; zero and anything else is refused. */
export function parseQor(amount) {
  const m = /^(\d{1,12})(?:\.(\d{1,6}))?$/.exec(amount);
  const uqor = m ? BigInt(m[1]) * 1_000_000n + BigInt((m[2] ?? "").padEnd(6, "0")) : 0n;
  if (uqor <= 0n) throw new Error(`"${amount}" is not a positive QOR amount with at most 6 decimals`);
  return uqor;
}
