// Paying from the owner's smart account, with limits the chain enforces.
//
// Without this, the agent pays from its own account and Deen's runtime enforces the owner's
// signed limit. That leaves two gaps the README admits: code that skips Deen and uses the agent's
// key directly isn't stopped, and nothing caps the total spent over a day.
//
// With it, the money stays in the OWNER's account. The owner links a separate ed25519 session key
// for the agent through QoreChain's abstractaccount module, with the "send" permission only, an
// expiry, and a spending rule: a cap per payment and a cap per UTC day, in uqor only. The agent
// signs each payment with that key (MsgExecuteCosmos) and the relayer broadcasts it. The chain
// checks the key, the expiry and the rule before any coin moves, so a stolen session key, or an
// agent that skips Deen entirely, still can't move more than the owner allowed. The owner can
// revoke the key at any time with one transaction.
//
// Who gets paid is still decided by Deen (the owner-signed payee in DeenRegistry); how much can
// leave, per payment and per day, is now decided by the chain.
import { createPrivateKey, createPublicKey, randomBytes, sign as edSign } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { TOKENS, tokenOf } from "./amount.mjs";
import {
  linkAuthenticatorMsgs, signAuthenticatorLinkEd25519, buildPhantomExecuteCosmos, fetchAuthNonce,
  assertAuthenticatorExecutionsSucceeded, fetchSpendingRules, fetchAuthenticators,
} from "@qorechain/sdk";

export const SESSION_LABEL = "deen-agent";
export const MAX_TTL_SECONDS = 23 * 3600; // the testnet allows session keys up to 24 hours

const PKCS8_ED25519 = Buffer.from("302e020100300506032b657004220420", "hex");

/** An ed25519 session key from a 32-byte seed, with the wallet shape the SDK builders take. */
export function sessionKey(seed) {
  if (seed.length !== 32) throw new Error("session key seed must be 32 bytes");
  const priv = createPrivateKey({ key: Buffer.concat([PKCS8_ED25519, Buffer.from(seed)]), format: "der", type: "pkcs8" });
  const publicKey = Uint8Array.from(Buffer.from(createPublicKey(priv).export({ format: "jwk" }).x, "base64url"));
  return {
    seed: Uint8Array.from(seed),
    publicKey,
    pubkeyHex: Buffer.from(publicKey).toString("hex"),
    wallet: { publicKey, signMessage: async (message) => Uint8Array.from(edSign(null, Buffer.from(message), priv)) },
  };
}

/** Load the agent's session key from disk, making one the first time. The file is secret. */
export function loadSessionKey(path) {
  if (!existsSync(path)) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify({ seed: randomBytes(32).toString("hex") }) + "\n", { mode: 0o600 });
  }
  return sessionKey(Buffer.from(JSON.parse(readFileSync(path, "utf8")).seed, "hex"));
}

function checkCaps(perTx, daily) {
  if (perTx <= 0n || daily <= 0n) throw new Error("both limits must be above zero");
  if (perTx > daily) throw new Error("the per-payment limit can't be above the daily limit");
}

/**
 * The spending rule the owner signs: QOR, and optionally fUSD, each capped per payment and per
 * UTC day. No other token can leave through the agent's key.
 */
export function spendingRule({ perTxUqor, dailyUqor, fusdPerTx, fusdDaily }) {
  const perTx = BigInt(perTxUqor), daily = BigInt(dailyUqor);
  checkCaps(perTx, daily);
  const rule = { id: "deen-agent-limits", perTxLimit: perTx, dailyLimit: daily, allowedDenoms: [TOKENS.QOR.denom], enabled: true, allowedEvmCalls: [], denomLimits: [] };
  if (fusdPerTx !== undefined || fusdDaily !== undefined) {
    const fPer = BigInt(fusdPerTx ?? 0), fDay = BigInt(fusdDaily ?? 0);
    checkCaps(fPer, fDay);
    rule.allowedDenoms.push(TOKENS.fUSD.denom);
    rule.denomLimits.push({ denom: TOKENS.fUSD.denom, perTxLimit: fPer.toString(), dailyLimit: fDay.toString() });
  }
  return rule;
}

/**
 * The owner's transaction that links the agent's session key: [MsgUpdateSpendingRules,
 * MsgRegisterAuthenticator]. The session key signs its own possession proof; the owner signs the
 * transaction (hybrid ML-DSA-87 + secp256k1).
 */
export function linkAgentMsgs({ chainId, owner, session, perTxUqor, dailyUqor, fusdPerTx, fusdDaily, ttlSeconds = MAX_TTL_SECONDS, now = Date.now() }) {
  if (ttlSeconds <= 0 || ttlSeconds > MAX_TTL_SECONDS) throw new Error(`session TTL must be 1..${MAX_TTL_SECONDS} seconds`);
  const proof = signAuthenticatorLinkEd25519({ chainId, account: owner, privateKey: session.seed });
  return linkAuthenticatorMsgs({
    owner, chainId, scheme: "ed25519", pubkey: session.publicKey, possessionProof: proof.possessionProof,
    permissions: ["send"], expiryUnix: BigInt(Math.floor(now / 1000) + ttlSeconds), label: SESSION_LABEL,
    spendingRule: spendingRule({ perTxUqor, dailyUqor, fusdPerTx, fusdDaily }),
  });
}

/** The owner's transaction that cuts the agent off. */
export function revokeAgentMsg({ owner, session }) {
  return {
    typeUrl: "/qorechain.abstractaccount.v1.MsgRevokeAuthenticator",
    value: { owner, accountAddress: owner, scheme: "ed25519", pubkey: session.publicKey },
  };
}

/**
 * A payFn for DeenAgent that pays from the owner's account with the agent's session key.
 * `broadcast(messages)` signs as the relayer and returns the delivered result.
 */
export function smartAccountPayFn({ rest, chainId, owner, relayer, session, broadcast, nonceOf = fetchAuthNonce }) {
  return async (to, amountUqor, token = "QOR") => {
    const { nonce, linked } = await nonceOf({ rest, address: owner, pubkey: session.publicKey });
    if (!linked) throw new Error("the agent's session key is not linked to the owner's account (or was revoked)");
    const msg = await buildPhantomExecuteCosmos({ wallet: session.wallet, relayer, chainId, account: owner, to, amount: `${BigInt(amountUqor)}${tokenOf(token).denom}`, nonce });
    const res = await broadcast([msg]);
    assertAuthenticatorExecutionsSucceeded(res, [msg]); // a refused execution still lands in a code-0 tx
    return res.transactionHash;
  };
}

/** What the chain holds for the owner's account: rules and linked keys. */
export async function smartAccountState({ rest, owner }) {
  const [rules, keys] = await Promise.all([fetchSpendingRules({ rest, address: owner }), fetchAuthenticators({ rest, address: owner })]);
  return { rules, keys };
}
