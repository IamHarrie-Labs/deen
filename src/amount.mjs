// QOR amounts, integer maths only: 1 QOR = 1,000,000 uqor.

/** "0.25" -> 250000n uqor. At most 6 decimals; zero and anything else is refused. */
export function parseQor(amount) {
  const m = /^(\d{1,12})(?:\.(\d{1,6}))?$/.exec(amount);
  const uqor = m ? BigInt(m[1]) * 1_000_000n + BigInt((m[2] ?? "").padEnd(6, "0")) : 0n;
  if (uqor <= 0n) throw new Error(`"${amount}" is not a positive QOR amount with at most 6 decimals`);
  return uqor;
}

/**
 * Tokens Deen can pay in. Both use 6 decimals, so parseQor's integer maths works for either.
 * fUSD is QoreChain's testnet dollar (the fest faucet's stablecoin), an ERC-20 that also lives in
 * the bank module under this denom, so a plain bank send moves it.
 */
export const TOKENS = {
  QOR: { symbol: "QOR", denom: "uqor", decimals: 6 },
  fUSD: { symbol: "fUSD", denom: "erc20:0x97143B771D34ddb9130b807b135Ae675A5a963CA", decimals: 6, erc20: "0x97143B771D34ddb9130b807b135Ae675A5a963CA" },
};

/** "QOR", "qor", "fusd" -> the token entry; anything else is refused. */
export function tokenOf(symbol = "QOR") {
  const t = Object.values(TOKENS).find((x) => x.symbol.toLowerCase() === String(symbol).toLowerCase());
  if (!t) throw new Error(`unknown token "${symbol}": Deen pays in ${Object.keys(TOKENS).join(" or ")}`);
  return t;
}

/** "0.05 QOR" or "50 fUSD" -> { amount: base units, token }, or null. */
export function parseLimitText(text) {
  const m = /^(\S+) (QOR|fUSD)$/.exec(text ?? "");
  if (!m) return null;
  try { return { amount: parseQor(m[1]), token: tokenOf(m[2]) }; } catch { return null; }
}
