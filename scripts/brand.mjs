// Writes the Deen wordmark and favicon as SVG files in docs/brand/. Run: npm run brand
// The letters are drawn as shapes (no font), so the files look the same everywhere.
import { writeFileSync, mkdirSync } from "node:fs";

export const GREEN = "#05e906";
const W = 9, T = 8, B = 48, Y_TOP = T + W / 2, Y_BOT = B - W / 2, MID = (T + B) / 2, GAP = 7;
const r = (n) => +n.toFixed(2);

const letters = {
  D: (x, fg) => ({ w: 34, svg: `<path d="M${r(x + W / 2)} ${T}V${B}M${x} ${Y_TOP}H${x + 14}A${(Y_BOT - Y_TOP) / 2} ${(Y_BOT - Y_TOP) / 2} 0 0 1 ${x + 14} ${Y_BOT}H${x}" fill="none" stroke="${fg}" stroke-width="${W}"/>` }),
  E: (x, fg) => ({ w: 25, svg: `<path d="M${r(x + W / 2)} ${T}V${B}M${x} ${Y_TOP}H${x + 25}M${x} ${Y_BOT}H${x + 25}M${r(x + W / 2)} ${MID}H${x + 21}" fill="none" stroke="${fg}" stroke-width="${W}"/>` }),
  N: (x, fg) => ({ w: 31, svg: `<path d="M${x} ${B}V${T}H${x + 9.5}L${x + 21.5} ${T + 25}V${T}H${x + 31}V${B}H${x + 21.5}L${x + 9.5} ${B - 25}V${B}Z" fill="${fg}"/>` }),
};

/** The DEEN wordmark with its green seal. fg is the letter colour. */
export function wordmark(fg, { title = true } = {}) {
  let x = 0, body = "";
  for (const ch of "DEEN") { const l = letters[ch](x, fg); body += l.svg; x += l.w + GAP; }
  body += `<rect x="${x}" y="${B - 9}" width="9" height="9" fill="${GREEN}"/>`;
  const w = x + 9;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 ${T} ${w} ${B - T}" width="${w * 3}" height="${(B - T) * 3}" role="img" aria-label="Deen">${title ? "<title>Deen</title>" : ""}${body}</svg>`;
}

/** Favicon: the D and the seal on a dark tile. */
export function favicon() {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#141414"/>` +
    `<g transform="translate(7 3) scale(1.05)">${letters.D(0, "#f5f5f5").svg}<rect x="38" y="39" width="9" height="9" fill="${GREEN}"/></g></svg>`;
}

if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, "/")}` || process.argv[1]?.endsWith("brand.mjs")) {
  const dir = new URL("../docs/brand/", import.meta.url);
  mkdirSync(dir, { recursive: true });
  writeFileSync(new URL("deen-wordmark.svg", dir), wordmark("#f5f5f5") + "\n");
  writeFileSync(new URL("deen-wordmark-dark.svg", dir), wordmark("#111111") + "\n");
  writeFileSync(new URL("favicon.svg", dir), favicon() + "\n");
  console.log("wrote docs/brand/deen-wordmark.svg, deen-wordmark-dark.svg, favicon.svg");
}
