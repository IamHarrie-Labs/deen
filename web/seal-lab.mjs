// The sealing lab on the website (bundled to docs/assets/seal-lab.js by `npm run web`).
//
// Everything runs in the visitor's browser with QoreChain's own QoreSeal library:
//  1. fetch the ML-KEM-1024 keys the owner and Deen's payer agent registered in the chain's KEM
//     registry, and check each signed recipient card against the account's ML-DSA-87 key on chain;
//  2. make a throwaway key pair for the visitor;
//  3. seal the visitor's memory exactly the way src/vault.mjs does (same purpose, same commitment,
//     same AAD) to the owner, the payer agent and the visitor;
//  4. let the visitor try to open it as themselves, as a stranger, after flipping a byte, and after
//     moving it onto another memory record.
// No server is involved apart from the chain's public REST endpoint. Nothing is sent anywhere.
import { seal, open, generateSealKeys, recipientOf, parseEnvelope, isQoreSealError } from "@qorechain/qoreseal";
import { resolveRecipient, fetchKemKey } from "@qorechain/qoreseal/network";
import { sha3_256 } from "@noble/hashes/sha3.js";

const PURPOSE = "deen-memory:v1"; // the purpose src/vault.mjs seals with
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const hex = (b) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
const unhex = (h) => Uint8Array.from(h.replace(/^0x/, "").match(/../g).map((x) => parseInt(x, 16)));
const rand = (n) => crypto.getRandomValues(new Uint8Array(n));
const utf8 = (s) => new TextEncoder().encode(s);
const shortAddr = (a) => a.slice(0, 10) + "…" + a.slice(-6);
const n = (x) => x.toLocaleString("en");

/** The vault's commitment: SHA3-256("deen-memory:v1\n" + slot + "\n" + text || salt). */
function commitmentOf(slot, text, salt) {
  const a = utf8(`${PURPOSE}\n${slot}\n${text}`), b = unhex(salt);
  const m = new Uint8Array(a.length + b.length); m.set(a); m.set(b, a.length);
  return "0x" + hex(sha3_256(m));
}

let cfg, readers = [], you = generateSealKeys(), last = null;

function line(cls, title, body) {
  const li = document.createElement("li");
  li.className = cls;
  li.innerHTML = `<span class="sl-tag">${esc(title)}</span><span>${body}</span>`;
  $("slLog").prepend(li);
}

async function loadRecipients() {
  cfg = await fetch("data/recipients.json").then((r) => r.json());
  const list = $("slRecipients");
  list.innerHTML = "";
  for (const r of cfg.recipients) {
    const li = document.createElement("li");
    li.innerHTML = `<b>${esc(r.label)}</b> <span class="mono">${esc(shortAddr(r.card.address))}</span><span class="sl-st">reading the chain…</span>`;
    list.appendChild(li);
    const st = li.querySelector(".sl-st");
    try {
      const kem = await fetchKemKey({ rest: cfg.rest, address: r.card.address });
      // checks the card's signature against the ML-DSA-87 key the chain holds for this address,
      // and that the card names the same ML-KEM-1024 key the chain's KEM registry holds
      const recipient = await resolveRecipient({ rest: cfg.rest, chainId: cfg.chainId, address: r.card.address, card: r.card });
      readers.push({ ...r, recipient });
      st.className = "sl-st ok";
      st.innerHTML = `ML-KEM-1024 key (${n(kem.publicKey.length)} bytes) registered at block ${n(Number(kem.registeredHeight))}; card signature checked against its ML-DSA-87 key on chain`;
    } catch (e) {
      st.className = "sl-st bad";
      st.textContent = `could not verify: ${isQoreSealError(e) ? e.code : e.message}`;
    }
  }
  const li = document.createElement("li");
  li.innerHTML = `<b>You</b> <span class="mono">${esc(hex(recipientOf(you).mlkemPublicKey.slice(0, 6)))}…</span><span class="sl-st ok">a fresh ML-KEM-1024 + X25519 key pair made in this tab just now, like a new agent joining</span>`;
  list.appendChild(li);
  $("slSeal").disabled = readers.length === 0;
}

function sealIt(ev) {
  ev?.preventDefault();
  const slot = "note:general";
  const text = $("slText").value.trim() || "(empty)";
  const memoryId = "0x" + hex(rand(32));
  const salt = "0x" + hex(rand(16));
  const commitment = commitmentOf(slot, text, salt);
  const plaintext = utf8(JSON.stringify({ v: 1, slot, text, salt, authority: 4, sources: ["web"], author: "visitor", at: new Date().toISOString() }));
  const recipients = [...readers.map((r) => r.recipient), recipientOf(you)];
  const t0 = performance.now();
  const envelope = seal({ chainId: cfg.chainId, purpose: PURPOSE, recipients, plaintext, aad: unhex(memoryId + commitment.slice(2)) });
  const ms = performance.now() - t0;
  last = { memoryId, commitment, envelope, plaintext };
  const p = parseEnvelope(envelope);
  $("slEnv").hidden = false;
  $("slSize").textContent = `${n(envelope.length)} bytes`;
  $("slSizeNote").textContent = `56 header + ${p.entries.length} × 1,664 per reader + ${n(plaintext.length)} sealed body, ${ms.toFixed(1)} ms in your browser`;
  $("slCommit").textContent = commitment;
  $("slMode").textContent = `${p.mode}: ML-KEM-1024 + X25519, then AES-256-GCM`;
  $("slHex").textContent = hex(envelope.slice(0, 96)) + "…";
  $("slLog").innerHTML = "";
  line("ok", "sealed", `to ${p.entries.length} readers. The page no longer holds the text: only the envelope and your own keys.`);
  for (const b of document.querySelectorAll(".sl-try")) b.disabled = false;
}

/** Open with the vault's checks: QoreSeal open with memoryId || commitment as AAD, then the commitment. */
function tryOpen(envelope, keys, memoryId, commitment) {
  try {
    const body = JSON.parse(new TextDecoder().decode(open({ chainId: cfg.chainId, purpose: PURPOSE, envelope, keys, aad: unhex(memoryId + commitment.slice(2)) })));
    if (commitmentOf(body.slot, body.text, body.salt) !== commitment) return { ok: false, error: "COMMITMENT_MISMATCH" };
    return { ok: true, body };
  } catch (e) {
    return { ok: false, error: isQoreSealError(e) ? e.code : e.message };
  }
}

const TRIES = {
  you() {
    const r = tryOpen(last.envelope, you, last.memoryId, last.commitment);
    if (r.ok) line("ok", "opened", `with your key: "${esc(r.body.text)}". The SHA3-256 commitment matches, so this is the exact text that was sealed.`);
    else line("bad", r.error, "unexpected: your own key should open it");
  },
  stranger() {
    const r = tryOpen(last.envelope, generateSealKeys(), last.memoryId, last.commitment);
    line(r.ok ? "bad" : "ok", r.ok ? "opened?!" : r.error, r.ok ? "unexpected" : "A key pair that isn't one of the readers gets nothing. Removed agents are in the same position for memories sealed after they left.");
  },
  flip() {
    const env = Uint8Array.from(last.envelope);
    env[env.length - 20] ^= 1;
    const r = tryOpen(env, you, last.memoryId, last.commitment);
    line(r.ok ? "bad" : "ok", r.ok ? "opened?!" : r.error, r.ok ? "unexpected" : "One bit changed in the ciphertext and AES-256-GCM refuses it. An agent with Deen pays nothing from an altered memory.");
  },
  move() {
    const otherId = "0x" + hex(rand(32));
    const r = tryOpen(last.envelope, you, otherId, last.commitment);
    line(r.ok ? "bad" : "ok", r.ok ? "opened?!" : r.error, r.ok ? "unexpected" : "The same envelope under another memory ID fails: the ID and commitment are authenticated data, so an attacker can't swap their envelope onto a memory the owner signed.");
  },
};

addEventListener("DOMContentLoaded", () => {
  if (!$("slForm")) return;
  $("slForm").addEventListener("submit", sealIt);
  for (const b of document.querySelectorAll(".sl-try")) b.addEventListener("click", () => TRIES[b.dataset.try]());
  loadRecipients().catch((e) => { $("slRecipients").innerHTML = `<li class="sl-st bad">Could not reach the chain: ${esc(e.message)}</li>`; });
});
