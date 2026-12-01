// Synthesizes an energetic trailer-style music bed, timed to the scenes in build/timeline.json.
// Everything is generated here (no samples), so there are no licensing questions.
import { readFileSync, writeFileSync } from "node:fs";

const here = new URL(".", import.meta.url);
const tl = JSON.parse(readFileSync(new URL("build/timeline.json", here), "utf8"));
const S = Object.fromEntries(tl.scenes.map((s) => [s.id, s]));
const SR = 48000, DUR = tl.total, N = Math.ceil(DUR * SR);
const L = new Float32Array(N), R = new Float32Array(N);
const BPM = 124, BEAT = 60 / BPM, BAR = BEAT * 4;
// put a downbeat exactly on the logo reveal
const DROP = S.meet.start;
const t0 = DROP - Math.ceil(DROP / BAR) * BAR;
let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
const add = (i, l, r = l) => { if (i >= 0 && i < N) { L[i] += l; R[i] += r; } };
const hz = (m) => 440 * Math.pow(2, (m - 69) / 12);

function kick(t, g = 1) {
  const s = Math.floor(t * SR); let ph = 0;
  for (let i = 0; i < SR * 0.45; i++) { const x = i / SR; ph += 2 * Math.PI * (48 + 120 * Math.exp(-x * 30)) / SR; const v = Math.sin(ph) * Math.exp(-x * 7) * g + (i < 60 ? rnd() * 0.25 * g : 0); add(s + i, v); }
}
function snare(t, g = 1) {
  const s = Math.floor(t * SR); let lp = 0, prev = 0;
  for (let i = 0; i < SR * 0.3; i++) { const x = i / SR; const n = rnd(); const hp = n - prev; prev = n; lp += 0.35 * (hp - lp); const v = (lp * 1.4 * Math.exp(-x * 16) + Math.sin(2 * Math.PI * 185 * x) * 0.5 * Math.exp(-x * 26)) * g; add(s + i, v * 0.95, v); }
}
function hat(t, g = 1, open = false) {
  const s = Math.floor(t * SR); let prev = 0; const d = open ? 14 : 55;
  for (let i = 0; i < SR * (open ? 0.25 : 0.06); i++) { const n = rnd(); const v = (n - prev) * 0.5 * Math.exp(-(i / SR) * d) * g; prev = n; add(s + i, v * 0.8, v); }
}
function tom(t, m, g = 1) {
  const s = Math.floor(t * SR); let ph = 0;
  for (let i = 0; i < SR * 0.5; i++) { const x = i / SR; ph += 2 * Math.PI * hz(m) * (1 + 0.6 * Math.exp(-x * 20)) / SR; add(s + i, Math.sin(ph) * Math.exp(-x * 6) * g * 0.8); }
}
function saw(ph) { return 2 * (ph - Math.floor(ph + 0.5)); }
function bass(t, m, len, g = 1) {
  const s = Math.floor(t * SR); let ph = 0, lp = 0; const f = hz(m);
  for (let i = 0; i < SR * len; i++) { const x = i / SR; ph += f / SR; const cut = 180 + 900 * Math.exp(-x * 12); lp += (1 - Math.exp(-2 * Math.PI * cut / SR)) * (saw(ph) + 0.6 * Math.sin(2 * Math.PI * ph) - lp); const env = Math.min(1, x * 300) * Math.exp(-x * 3) * (x > len - 0.01 ? (len - x) / 0.01 : 1); add(s + i, lp * env * g); }
}
function pluck(t, m, g = 1, pan = 0) {
  const s = Math.floor(t * SR); let ph = 0, lp = 0; const f = hz(m);
  for (let i = 0; i < SR * 0.35; i++) { const x = i / SR; ph += f / SR; const sq = ph % 1 < 0.5 ? 1 : -1; lp += (1 - Math.exp(-2 * Math.PI * (600 + 3000 * Math.exp(-x * 20)) / SR)) * (sq - lp); const v = lp * Math.exp(-x * 11) * g; add(s + i, v * (1 - pan), v * (1 + pan)); }
}
function pad(t, notes, len, g = 1) {
  const s = Math.floor(t * SR); const ph = notes.flatMap((m) => [0, 0, 0].map(() => Math.random())); let lp = 0, lp2 = 0;
  for (let i = 0; i < SR * len; i++) {
    const x = i / SR; let l = 0, r = 0;
    notes.forEach((m, j) => [-0.12, 0, 0.12].forEach((d, k) => { const idx = j * 3 + k; ph[idx] += hz(m + d) / SR; const v = saw(ph[idx]); if (k === 0) l += v; else if (k === 2) r += v; else { l += v * 0.5; r += v * 0.5; } }));
    lp += 0.03 * (l - lp); lp2 += 0.03 * (r - lp2);
    const env = Math.min(1, x / 0.8) * Math.min(1, (len - x) / 0.8);
    add(s + i, lp * env * g * 0.12, lp2 * env * g * 0.12);
  }
}
function impact(t, g = 1) {
  const s = Math.floor(t * SR); let ph = 0, lp = 0;
  for (let i = 0; i < SR * 2.2; i++) { const x = i / SR; ph += 2 * Math.PI * (36 + 60 * Math.exp(-x * 9)) / SR; lp += 0.08 * (rnd() - lp); const v = (Math.sin(ph) * Math.exp(-x * 2.2) * 1.1 + lp * 2.2 * Math.exp(-x * 3)) * g; add(s + i, v, v * 0.97); }
}
function riser(tEnd, len, g = 1) {
  const s = Math.floor((tEnd - len) * SR); let prev = 0, lp = 0;
  for (let i = 0; i < SR * len; i++) { const x = i / SR / len; const n = rnd(); const hp = n - prev; prev = n; lp += (0.02 + 0.5 * x * x) * (hp - lp); const v = lp * Math.pow(x, 2.2) * g * 1.6; add(s + i, v * (1 - 0.3 * Math.sin(x * 30)), v * (1 + 0.3 * Math.sin(x * 30))); }
}
function whoosh(t, g = 1) {
  const s = Math.floor((t - 0.35) * SR); let lp = 0;
  for (let i = 0; i < SR * 0.7; i++) { const x = i / SR / 0.7; lp += (0.03 + 0.25 * Math.sin(Math.PI * x)) * (rnd() - lp); const v = lp * Math.sin(Math.PI * x) * g; add(s + i, v * (1 - x), v * x); }
}

// A minor: Am F C G
const prog = [[45, [57, 60, 64]], [41, [57, 60, 65]], [48, [55, 60, 64]], [43, [55, 59, 62]]];
const end = DUR - 3.2;
for (let bar = 0, tb = t0; tb < DUR; bar++, tb += BAR) {
  const [root, ch] = prog[((bar % 4) + 4) % 4];
  const intro = tb < DROP - 0.01; // hook + problem: tension
  const outro = tb >= S.outro.start - 0.6;
  const bench = tb >= S.bench.start - 0.6 && !outro;
  if (tb + BAR < 0 || tb > DUR) continue;
  if (outro) { pad(Math.max(0, tb), ch.map((m) => m - 12), BAR * 2, 1.2); continue; }
  for (let b = 0; b < 4; b++) {
    const tt = tb + b * BEAT;
    if (tt < 0.4) continue;
    if (intro) {
      // pulsing tension: ticking hats, low pulse bass, toms on the last bar
      for (let e = 0; e < 2; e++) bass(tt + e * BEAT / 2, root - 12, BEAT / 2 - 0.02, 0.32);
      hat(tt + BEAT / 2, 0.25);
      if (b === 0) kick(tt, 0.55);
      if (tb + BAR > DROP - 0.01) { tom(tt, 45 - b * 2, 0.9); for (let r = 0; r < 4; r++) snare(tt + r * BEAT / 4, 0.12 + 0.12 * (b * 4 + r) / 16); }
    } else {
      kick(tt, 1);
      if (b % 2 === 1) snare(tt, bench ? 0.75 : 0.6);
      hat(tt + BEAT / 2, 0.4, b === 3);
      hat(tt + BEAT / 4, 0.15); hat(tt + 3 * BEAT / 4, 0.15);
      for (let e = 0; e < 2; e++) bass(tt + e * BEAT / 2, root, BEAT / 2 - 0.02, 0.8);
      for (let q = 0; q < 4; q++) { const m = ch[(b * 4 + q) % 3] + (q === 3 ? 12 : 0); pluck(tt + q * BEAT / 4, m, 0.16, ((b * 4 + q) % 2 ? 0.4 : -0.4)); pluck(tt + q * BEAT / 4 + BEAT * 0.75, m, 0.05, 0); }
      if (bench && b === 3) for (let r = 0; r < 4; r++) snare(tt + r * BEAT / 4, 0.25);
    }
  }
  if (intro) pad(Math.max(0, tb), ch.map((m) => m - 12), BAR, 0.8);
  else if (!bench) pad(tb, ch.map((m) => m - 12), BAR, 0.6);
}
// transitions: whoosh on every scene change, riser + impact into the logo and the outro
tl.scenes.forEach((s, i) => { if (i) whoosh(s.start - 0.45, 0.35); });
riser(DROP, BAR, 0.6); impact(DROP, 1.0);
impact(S.outro.start - 0.45, 0.8); riser(S.outro.start - 0.45, BAR, 0.4);
impact(0.6, 0.6);
// sidechain feel: duck everything except kick a touch on each beat after the drop
for (let i = 0; i < N; i++) {
  const t = i / SR; if (t < DROP || t > S.outro.start - 0.6) continue;
  const ph = ((t - t0) % BEAT) / BEAT; const d = 0.55 + 0.45 * Math.min(1, ph * 4);
  L[i] *= d; R[i] *= d;
}
// fade out at the end, normalise, write 16-bit WAV
let peak = 0;
for (let i = 0; i < N; i++) { const t = i / SR; const f = Math.min(1, (DUR - t) / 2.5); L[i] = Math.tanh(L[i] * 0.9) * f; R[i] = Math.tanh(R[i] * 0.9) * f; peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i])); }
const buf = Buffer.alloc(44 + N * 4);
buf.write("RIFF", 0); buf.writeUInt32LE(36 + N * 4, 4); buf.write("WAVEfmt ", 8); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(2, 22);
buf.writeUInt32LE(SR, 24); buf.writeUInt32LE(SR * 4, 28); buf.writeUInt16LE(4, 32); buf.writeUInt16LE(16, 34); buf.write("data", 36); buf.writeUInt32LE(N * 4, 40);
const g = 0.89 / peak;
for (let i = 0; i < N; i++) { buf.writeInt16LE(Math.round(L[i] * g * 32767), 44 + i * 4); buf.writeInt16LE(Math.round(R[i] * g * 32767), 46 + i * 4); }
writeFileSync(new URL("build/music.wav", here), buf);
console.log("wrote build/music.wav", DUR.toFixed(1) + "s", "drop at", DROP);
