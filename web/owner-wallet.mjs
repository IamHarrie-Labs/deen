// Owner tools on the website, signed in the owner's own wallet (bundled to docs/assets/owner-wallet.js
// by `npm run web`).
//
// When the agent pays from the owner's smart account, Deen's relayer submits the MsgExecuteCosmos
// and pays its gas. If the relayer runs dry, payments stop. This panel lets the owner top it up from
// QoreX without touching a terminal or a mnemonic.
//
// It uses QoreChain's wallet adapter the way its README says a dApp should: the page builds one
// MsgSend and hands it to QoreX with qorexSignAndBroadcast. QoreX shows the decoded message and the
// fee, builds the transaction for the selected account, adds the ML-DSA-87 hybrid signature, and
// broadcasts it. The page never sees a key.
//
// The wallet adapter refuses account-authority messages from web pages (linking or revoking the
// agent's session key, changing spending rules), so those stay with QoreX's own screens or
// `npm run owner`. That is the right split: a web page should not be able to raise the agent's limits.
import { MsgSend } from "cosmjs-types/cosmos/bank/v1beta1/tx";
import { hasQorexSignAndBroadcast, getQorexNative, connectQorex, qorexSignAndBroadcast, isQorexRejection } from "@qorechain/wallet-adapter";

export const CHAIN_ID = "qorechain-diana";
export const REST = "https://api-testnet.qore.host";
export const RELAYER = "qor129r9vxc52rjydj9378p9j7fux43znnv7p8d4p6";
const EXPLORER = "https://explore.qore.network/tx/";

/** "0.5" QOR -> 500000 uqor, exact (no floats). */
export function toUqor(text) {
  const m = /^\s*(\d+)(?:\.(\d{1,6}))?\s*$/.exec(String(text));
  if (!m) throw new Error("enter an amount in QOR, up to 6 decimals");
  const v = BigInt(m[1]) * 1_000_000n + BigInt((m[2] ?? "").padEnd(6, "0"));
  if (v <= 0n) throw new Error("the amount must be above zero");
  if (v > 5_000_000n) throw new Error("top-ups are capped at 5 QOR here");
  return v;
}

/** The one message this panel ever asks QoreX to sign. */
export function topUpMessage(from, uqor) {
  return {
    typeUrl: "/cosmos.bank.v1beta1.MsgSend",
    value: MsgSend.encode(MsgSend.fromPartial({ fromAddress: from, toAddress: RELAYER, amount: [{ denom: "uqor", amount: String(uqor) }] })).finish(),
  };
}

async function relayerBalance() {
  const r = await fetch(`${REST}/cosmos/bank/v1beta1/balances/${RELAYER}/by_denom?denom=uqor`);
  if (!r.ok) throw new Error(`REST ${r.status}`);
  return BigInt((await r.json()).balance?.amount ?? 0);
}

const qor = (u) => (Number(u) / 1e6).toLocaleString("en", { maximumFractionDigits: 6 });
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

function init() {
  const $ = (id) => document.getElementById(id);
  if (!$("owBtn")) return;
  const say = (html, cls = "") => { $("owStatus").className = "sl-st " + cls; $("owStatus").innerHTML = html; };
  const refresh = () => relayerBalance().then((b) => { $("owBal").textContent = `${qor(b)} QOR`; }).catch(() => { $("owBal").textContent = "unavailable"; });
  refresh(); setInterval(refresh, 15000);
  // QoreX injects its provider after load, so check again shortly.
  const detect = () => {
    if (hasQorexSignAndBroadcast()) say("QoreX found. You'll see the exact message and fee before anything is signed.", "ok");
    else if (getQorexNative()) say("This QoreX build can't sign and broadcast. Update QoreX (extension 0.3.5 or later).", "bad");
    else say('QoreX not found. Install the QoreX extension, or open this page in the QoreX app, to use this panel.');
  };
  detect(); setTimeout(detect, 1200);
  $("owForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    let uqor;
    try { uqor = toUqor($("owAmt").value); } catch (err) { return say(esc(err.message), "bad"); }
    $("owBtn").disabled = true;
    try {
      const p = await connectQorex({ chainId: CHAIN_ID });
      const { bech32Address: from } = await p.getKey(CHAIN_ID);
      say(`Waiting for QoreX: send ${qor(uqor)} QOR from <span class="mono">${esc(from)}</span> to the relayer…`);
      const res = await qorexSignAndBroadcast({ chainId: CHAIN_ID, messages: [topUpMessage(from, uqor)], memo: "deen: relayer gas top-up", gasLimit: 200_000 });
      if (res.code !== 0) throw new Error(`the chain refused it with code ${res.code}`);
      say(`Sent. <a class="txl" href="${EXPLORER}${esc(res.txHash)}?network=testnet" target="_blank" rel="noopener">${esc(res.txHash.slice(0, 16))}…</a>`, "ok");
      setTimeout(refresh, 4000);
    } catch (err) {
      if (isQorexRejection(err)) say("You declined in QoreX. Nothing was sent.");
      else say(esc(err.message), "bad");
    } finally {
      $("owBtn").disabled = false;
    }
  });
}

if (typeof document !== "undefined") document.readyState === "loading" ? document.addEventListener("DOMContentLoaded", init) : init();
