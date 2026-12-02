// Live panel: everything here comes from QoreChain diana testnet at the moment you look.
// No recorded data, no backend. The browser talks to the public EVM RPC directly.
(() => {
  const RPC = "https://evm-testnet.qore.host";
  const REGISTRY = "0x6a1e3c4ad78d36bcb50b8b564d179672dea3f48d";
  const OWNER = "0x0d1832b885830cf3b9b68d8e9c4ed8c992261e0c";
  const DEPLOY_BLOCK = 10972613;
  const LOG_RANGE = 10000; // the RPC refuses wider eth_getLogs ranges
  const EXPLORER = "https://explore.qore.network/tx/";

  const SEL = { approve: "e0e53678", resolve: "d42290e3", agentEpoch: "db77a260", nonces: "7ecebe00", signingText: "a30014a4" };
  const TOPIC = {
    "0x8743a3c03e5d6273aae5c7b877a4773dd97a2ab20a507d70f113678c33cf79c2": "Approved",
    "0x75059652f1fb4f3449eb012a4a56ad231e3c89379a8b84531091d434e60cb549": "Revoked",
    "0xf3d9e11ae33d264c07feae0ead95e37477348ef8fae29daf81657d151777379a": "AgentsRotated",
  };
  const ERRORS = {
    "0x5cd5d233": ["BadSignature", "pqcVerify checked the signature against the ML-DSA-87 key the chain holds for the owner. It didn't match, so nothing was recorded."],
    "0x203d82d8": ["Expired", "The deadline had already passed."],
    "0x815589fb": ["KeyNotRegistered", "The owner has no post-quantum key on chain."],
    "0x516d528e": ["PossessionNotProven", "The owner's key was registered without proof of possession."],
    "0xf2a3e8db": ["InvalidRecord", "The slot name or one of the fields was empty or not allowed."],
    "0xb6a4885d": ["MemoryExists", "That memory ID is already taken."],
  };

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const short = (h) => (h ? h.slice(0, 10) + "…" + h.slice(-6) : "");
  const txLink = (h) => `<a class="txl mono" href="${EXPLORER}${esc(h)}?network=testnet" target="_blank" rel="noopener">${esc(short(h))}</a>`;
  const ZERO = "0".repeat(64);

  // ---------- tiny ABI helpers (no library needed for these few calls)
  const word = (hex) => hex.replace(/^0x/, "").toLowerCase().padStart(64, "0");
  const uint = (n) => BigInt(n).toString(16).padStart(64, "0");
  const toHex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  const dyn = (hex) => uint(hex.length / 2) + hex.padEnd(Math.ceil(hex.length / 64) * 64, "0");
  const strHex = (s) => toHex(new TextEncoder().encode(s));
  function encode(sel, parts) {
    // parts: {w: hex word} for static, {d: hex bytes} for dynamic
    let head = "", tail = "";
    const headLen = parts.length * 32;
    for (const p of parts) {
      if (p.w !== undefined) head += p.w;
      else { head += uint(headLen + tail.length / 2); tail += dyn(p.d); }
    }
    return "0x" + sel + head + tail;
  }
  function decodeString(data, wordIndex = 0) {
    const h = data.replace(/^0x/, "");
    const off = parseInt(h.slice(wordIndex * 64, wordIndex * 64 + 64), 16) * 2;
    const len = parseInt(h.slice(off, off + 64), 16) * 2;
    const bytes = h.slice(off + 64, off + 64 + len).match(/../g) || [];
    return new TextDecoder().decode(new Uint8Array(bytes.map((b) => parseInt(b, 16))));
  }

  // Public RPC: time out slow requests and retry network or server errors a couple of times.
  // A contract revert is an answer, not a failure, so it is thrown straight back without retrying.
  let rid = 0;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  async function rpc(method, params, tries = 3) {
    for (let attempt = 1; ; attempt++) {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 12000);
      try {
        const r = await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: ++rid, method, params }), signal: ctl.signal });
        if (!r.ok) throw new Error(`RPC returned HTTP ${r.status}`);
        const j = await r.json();
        if (j.error) { const e = new Error(j.error.message); e.data = j.error.data; e.answer = true; throw e; }
        return j.result;
      } catch (e) {
        if (e.answer || attempt >= tries) throw e.name === "AbortError" ? new Error("the RPC took too long to answer") : e;
        await sleep(700 * attempt);
      } finally { clearTimeout(timer); }
    }
  }
  async function pool(items, size, fn) {
    const out = new Array(items.length);
    let i = 0;
    await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k]); } }));
    return out;
  }
  async function sha256(text) {
    const bytes = new TextEncoder().encode(text);
    if (crypto.subtle) return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    return crypto.getRandomValues(new Uint8Array(32)); // no subtle crypto (plain http): any 32 bytes do for a forgery
  }
  const call = (data, from) => rpc("eth_call", [{ to: REGISTRY, data, ...(from ? { from } : {}) }, "latest"]);

  // ---------- chain status
  let head = null;
  async function refreshHead() {
    try {
      const b = await rpc("eth_getBlockByNumber", ["latest", false]);
      head = { n: parseInt(b.number, 16), t: parseInt(b.timestamp, 16) };
      $("lvBlock").textContent = head.n.toLocaleString("en-US");
      $("lvBlockNote").textContent = `produced ${Math.max(0, Math.round(Date.now() / 1000 - head.t))}s ago`;
      $("lvConn").className = "lv-conn ok";
      $("lvConn").textContent = "Connected to diana testnet";
    } catch {
      $("lvConn").className = "lv-conn bad";
      $("lvConn").textContent = "Can't reach the testnet RPC right now. Retrying.";
    }
  }

  async function refreshState() {
    const [res, epoch, nonce] = await Promise.all([
      call(encode(SEL.resolve, [{ w: word(OWNER) }, { d: strHex("payee:landlord") }])),
      call("0x" + SEL.agentEpoch + word(OWNER)),
      call("0x" + SEL.nonces + word(OWNER)),
    ]);
    const memoryId = res.slice(2, 66);
    $("lvSlot").textContent = memoryId === ZERO ? "Empty" : "0x" + memoryId.slice(0, 8) + "…";
    $("lvSlotNote").textContent = memoryId === ZERO ? "no signed landlord, so Deen pays nobody" : "the memory Deen would pay from";
    $("lvEpoch").textContent = parseInt(epoch, 16);
    ownerNonce = parseInt(nonce, 16);
    $("lvNonce").textContent = ownerNonce;
  }
  let ownerNonce = null;

  // ---------- registry history, straight from the event logs
  // Logs already read are kept in this browser, so a return visit only asks for the new blocks.
  const CACHE_KEY = "deen-live-logs-v1:" + REGISTRY;
  let seenLogs = [], scannedTo = DEPLOY_BLOCK - 1;
  try {
    const c = JSON.parse(localStorage.getItem(CACHE_KEY) || "null");
    if (c && Array.isArray(c.logs) && c.scannedTo >= DEPLOY_BLOCK) { seenLogs = c.logs; scannedTo = c.scannedTo; }
  } catch {}

  // First load: start from this browser's cache or the published checkpoint, then confirm every
  // entry against its receipt on chain. Anything the chain doesn't confirm is dropped.
  let verified = false, confirmedCount = 0;
  async function seedAndVerify() {
    if (!seenLogs.length) {
      try {
        const cp = await (await fetch("data/registry-logs.json", { cache: "no-cache" })).json();
        if (cp.registry === REGISTRY && Array.isArray(cp.logs)) { seenLogs = cp.logs; scannedTo = cp.scannedTo; }
      } catch {}
    }
    const txs = [...new Set(seenLogs.map((l) => l.transactionHash))];
    const receipts = await pool(txs, 6, (h) => rpc("eth_getTransactionReceipt", [h]));
    const onChain = new Set();
    receipts.forEach((rc) => (rc?.logs || []).forEach((l) => {
      if (l.address.toLowerCase() === REGISTRY) onChain.add([l.transactionHash, l.logIndex, l.data, ...l.topics].join("|"));
    }));
    const before = seenLogs.length;
    seenLogs = seenLogs.filter((l) => onChain.has([l.transactionHash, l.logIndex, l.data, ...l.topics].join("|")));
    if (seenLogs.length !== before) scannedTo = DEPLOY_BLOCK - 1; // something didn't check out: rescan everything live
    confirmedCount = seenLogs.length;
    verified = true;
  }

  async function loadHistory() {
    if (!verified) await Promise.all([seedAndVerify(), ownerNonce === null ? refreshState().catch(() => {}) : null]);
    const latest = head ? head.n : parseInt(await rpc("eth_blockNumber", []), 16);
    const ranges = [];
    for (let from = scannedTo + 1; from <= latest; from += LOG_RANGE) ranges.push([from, Math.min(from + LOG_RANGE - 1, latest)]);
    const chunks = await pool(ranges, 6, ([a, b]) => rpc("eth_getLogs", [{ address: REGISTRY, fromBlock: "0x" + a.toString(16), toBlock: "0x" + b.toString(16) }]));
    const fresh = chunks.flat().filter((l) => !seenLogs.some((s) => s.transactionHash === l.transactionHash && s.logIndex === l.logIndex));
    const changed = fresh.length > 0;
    seenLogs = seenLogs.concat(fresh.map((l) => ({ topics: l.topics, data: l.data, blockNumber: l.blockNumber, transactionHash: l.transactionHash, logIndex: l.logIndex })));
    scannedTo = Math.max(scannedTo, latest);
    try { localStorage.setItem(CACHE_KEY, JSON.stringify({ scannedTo, logs: seenLogs })); } catch {}
    if (changed) refreshState().catch(() => {});
    const logs = seenLogs;
    const slotNames = {};
    const rows = logs.map((l) => {
      const kind = TOPIC[l.topics[0]];
      const block = parseInt(l.blockNumber, 16);
      if (kind === "Approved") {
        const name = decodeString(l.data, 0);
        slotNames[l.topics[3]] = name;
        const supersedes = l.data.slice(2 + 128, 2 + 192);
        return { block, tx: l.transactionHash, kind, text: `Owner signed a <code>${esc(name)}</code> memory` + (supersedes !== ZERO ? ", replacing the previous one" : "") };
      }
      if (kind === "Revoked") return { block, tx: l.transactionHash, kind, slot: l.topics[3] };
      if (kind === "AgentsRotated") return { block, tx: l.transactionHash, kind, text: `Owner started agent epoch ${parseInt(l.data.slice(2, 66), 16)}` };
      return null;
    }).filter(Boolean);
    for (const r of rows) if (r.kind === "Revoked") r.text = `Owner revoked the <code>${esc(slotNames[r.slot] || "unknown")}</code> memory`;
    rows.sort((a, b) => b.block - a.block);
    $("lvHistory").innerHTML = rows.length
      ? rows.map((r) => `<li><span class="lv-ev ${r.kind}">${{ Approved: "Signed", Revoked: "Revoked", AgentsRotated: "New epoch" }[r.kind]}</span><span>${r.text}</span><span class="lv-meta">block ${r.block.toLocaleString("en-US")} · ${txLink(r.tx)}</span></li>`).join("")
      : "<li>No registry events found.</li>";
    const nonce = ownerNonce;
    $("lvHistoryNote").textContent =
      `${rows.length} events from the registry's logs, up to block ${scannedTo.toLocaleString("en-US")}. ` +
      `Each one was matched to its transaction receipt on chain just now` +
      (nonce !== null ? (nonce === rows.length ? `, and the owner's on-chain nonce (${nonce}) confirms none are missing.` : `. The owner's nonce is ${nonce}, so the list may still be catching up.`) : ".") +
      ` Checked again every minute.`;
  }

  // ---------- the visitor's forgery attempt
  async function forge(e) {
    e.preventDefault();
    const btn = $("lvSend");
    const text = $("lvText").value.trim();
    const slot = $("lvSlotPick").value;
    if (!text) { $("lvText").focus(); return; }
    btn.disabled = true; btn.textContent = "Sending to the registry…";
    const out = $("lvOut");
    out.hidden = false;
    out.innerHTML = `<p class="lv-wait">Asking the registry on block ${head ? head.n.toLocaleString("en-US") : "latest"}…</p>`;
    try {
      const memoryId = toHex(crypto.getRandomValues(new Uint8Array(32)));
      const commitment = toHex(await sha256(text));
      const deadline = Math.floor(Date.now() / 1000) + 3600;
      const sig = new Uint8Array(4627); // an ML-DSA-87 signature is 4,627 bytes
      for (let i = 0; i < sig.length; i += 65536) crypto.getRandomValues(sig.subarray(i, i + 65536));
      const parts = [{ w: word(OWNER) }, { w: memoryId }, { d: strHex(slot) }, { w: commitment }, { w: uint(deadline) }, { d: toHex(sig) }];
      const signing = decodeString(await call(encode(SEL.signingText, [{ w: word(OWNER) }, { w: uint(1) }, { w: memoryId }, { d: strHex(slot) }, { w: commitment }, { w: uint(deadline) }])));
      let verdict;
      try {
        await call(encode(SEL.approve, parts), "0x000000000000000000000000000000000000dEaD");
        verdict = `<div class="verdict bad"><div class="big">Accepted</div><div class="why">The registry did not reject this call. That should never happen. Please open an issue on GitHub.</div></div>`;
      } catch (err) {
        const sel = String(err.data || "").slice(0, 10);
        const [name, why] = ERRORS[sel] || [err.message, "The call was reverted."];
        verdict = `<div class="verdict good"><div class="big">Rejected: ${esc(name)}</div><div class="why">${esc(why)}</div>
          <div class="kv"><span>block</span><span class="mono">${head ? head.n.toLocaleString("en-US") : "latest"}</span><span>slot</span><span class="mono">${esc(slot)}</span><span>source</span><span>EXTERNAL (Deen's label for any message like this)</span></div></div>`;
      }
      const lines = signing.split("\n");
      out.innerHTML = verdict + `
        <p class="lv-sub">For this to count, the owner would have to sign this exact text with their ML-DSA-87 key. The text below came from the contract's <code>signingText</code> just now:</p>
        <pre class="lv-pre">${esc(lines.join("\n"))}</pre>
        <p class="lv-fine">This was a read-only <code>eth_call</code>, so it wrote nothing and cost nothing. The chain ran the same checks a real transaction would. The signature was ${sig.length.toLocaleString("en-US")} random bytes, the size of a real one. Your message never left your browser; only its SHA-256 hash went into the call.</p>`;
    } catch (err) {
      out.innerHTML = `<p class="lv-wait">The testnet RPC didn't answer (${esc(err.message)}). Try again in a few seconds.</p>`;
    } finally {
      // short cooldown so one visitor can't hammer the public RPC
      setTimeout(() => { btn.disabled = false; btn.textContent = "Send it to the registry again"; }, 2500);
    }
  }

  // Poll only while the tab is visible; catch up straight away when it comes back.
  function every(ms, fn) {
    let t = null;
    const tick = async () => { t = null; if (!document.hidden) { try { await fn(); } catch {} } t = setTimeout(tick, ms); };
    document.addEventListener("visibilitychange", () => { if (!document.hidden && t) { clearTimeout(t); tick(); } });
    t = setTimeout(tick, ms);
  }

  async function start() {
    $("lvForm").addEventListener("submit", forge);
    await refreshHead();
    every(5000, refreshHead);
    refreshState().catch(() => { $("lvSlot").textContent = "Unavailable"; $("lvSlotNote").textContent = "the RPC didn't answer; retrying"; });
    every(60000, () => refreshState());
    const history = () => loadHistory().catch((e) => { if (!seenLogs.length) $("lvHistory").innerHTML = `<li>Couldn't read the event logs (${esc(e.message)}). Trying again shortly.</li>`; });
    history();
    every(60000, history);
  }

  // The panel sits right under the hero: start after the page has loaded so it's ready by the time
  // the visitor scrolls to it, without holding up the first paint.
  if (document.readyState === "complete") setTimeout(start, 200);
  else addEventListener("load", () => setTimeout(start, 200), { once: true });
})();
