// The smart-account payment path, offline: what the owner signs, and what the agent's session
// key signs. The limits themselves are enforced by the chain; deployments/smart-account-run.json
// records that on testnet.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createPublicKey, verify } from "node:crypto";
import { cosmosAuthSignBytes, verifyAuthenticatorLinkProof } from "@qorechain/sdk";
import { sessionKey, linkAgentMsgs, revokeAgentMsg, spendingRule, smartAccountPayFn, MAX_TTL_SECONDS } from "../src/smart-account.mjs";

const CHAIN = "qorechain-diana";
const OWNER = "qor1p5vr9wy9svx08wdk3k8fcnkcexfzv8svr0lpwk";
const LANDLORD = "qor1fj7lemsw6pkse4l79vr8gszxw3ret9dyx8l2v5";
const session = sessionKey(new Uint8Array(32).fill(7));
const edVerify = (pub, msg, sig) => verify(null, Buffer.from(msg), createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: Buffer.from(pub).toString("base64url") }, format: "jwk" }), Buffer.from(sig));

describe("smart account: what the owner signs", () => {
  const now = Date.UTC(2026, 11, 2);
  const [rules, reg] = linkAgentMsgs({ chainId: CHAIN, owner: OWNER, session, perTxUqor: 50_000n, dailyUqor: 100_000n, now });

  it("sets one uqor-only rule with both caps, then links the key with send permission only", () => {
    assert.equal(rules.typeUrl, "/qorechain.abstractaccount.v1.MsgUpdateSpendingRules");
    assert.deepEqual(rules.value.rules.map((r) => [String(r.perTxLimit), String(r.dailyLimit), r.allowedDenoms, r.enabled]), [["50000", "100000", ["uqor"], true]]);
    assert.equal(reg.typeUrl, "/qorechain.abstractaccount.v1.MsgRegisterAuthenticator");
    assert.deepEqual(reg.value.permissions, ["send"]);
    assert.equal(reg.value.accountAddress, OWNER);
    assert.equal(BigInt(reg.value.expiryUnix), BigInt(now / 1000 + MAX_TTL_SECONDS));
  });

  it("carries a possession proof made by the session key itself", () => {
    assert.ok(verifyAuthenticatorLinkProof({ chainId: CHAIN, account: OWNER, scheme: "ed25519", pubkey: session.publicKey, possessionProof: reg.value.possessionProof }));
    assert.ok(!verifyAuthenticatorLinkProof({ chainId: "qorechain-mainnet", account: OWNER, scheme: "ed25519", pubkey: session.publicKey, possessionProof: reg.value.possessionProof }));
  });

  it("refuses rules that don't bound spending, and session keys that outlive the chain's limit", () => {
    assert.throws(() => spendingRule({ perTxUqor: 0n, dailyUqor: 100n }));
    assert.throws(() => spendingRule({ perTxUqor: 200n, dailyUqor: 100n }));
    assert.throws(() => linkAgentMsgs({ chainId: CHAIN, owner: OWNER, session, perTxUqor: 1n, dailyUqor: 1n, ttlSeconds: 2 * 86400 }));
  });

  it("can add fUSD with its own caps, and nothing else", () => {
    const r = spendingRule({ perTxUqor: 50_000n, dailyUqor: 100_000n, fusdPerTx: 50_000_000n, fusdDaily: 100_000_000n });
    assert.deepEqual(r.allowedDenoms, ["uqor", "erc20:0x97143B771D34ddb9130b807b135Ae675A5a963CA"]);
    assert.deepEqual(r.denomLimits, [{ denom: "erc20:0x97143B771D34ddb9130b807b135Ae675A5a963CA", perTxLimit: "50000000", dailyLimit: "100000000" }]);
  });

  it("can revoke the key", () => {
    const m = revokeAgentMsg({ owner: OWNER, session });
    assert.equal(m.typeUrl, "/qorechain.abstractaccount.v1.MsgRevokeAuthenticator");
    assert.deepEqual(m.value.pubkey, session.publicKey);
  });
});

describe("smart account: what the agent signs", () => {
  it("pays from the owner's account with a session-key signature over the chain's digest", async () => {
    let sent;
    const pay = smartAccountPayFn({
      rest: "unused", chainId: CHAIN, owner: OWNER, relayer: "qor1relayer", session,
      nonceOf: async () => ({ nonce: 4n, linked: true }),
      broadcast: async ([m]) => ((sent = m), { transactionHash: "AB12", msgResponses: [], events: [] }),
    });
    assert.equal(await pay(LANDLORD, 50_000n), "AB12");
    assert.equal(sent.typeUrl, "/qorechain.abstractaccount.v1.MsgExecuteCosmos");
    assert.equal(sent.value.account, OWNER);
    assert.equal(sent.value.to, LANDLORD);
    const digest = cosmosAuthSignBytes({ chainId: CHAIN, account: OWNER, pubkey: session.publicKey, to: LANDLORD, amount: "50000uqor", nonce: 4n });
    assert.ok(edVerify(session.publicKey, digest, sent.value.signature));
    // the same signature does not cover a different recipient
    const other = cosmosAuthSignBytes({ chainId: CHAIN, account: OWNER, pubkey: session.publicKey, to: OWNER, amount: "50000uqor", nonce: 4n });
    assert.ok(!edVerify(session.publicKey, other, sent.value.signature));
  });

  it("does not try to pay once the owner has revoked the key", async () => {
    const pay = smartAccountPayFn({
      rest: "unused", chainId: CHAIN, owner: OWNER, relayer: "qor1relayer", session,
      nonceOf: async () => ({ nonce: 5n, linked: false }),
      broadcast: async () => assert.fail("nothing should be broadcast"),
    });
    await assert.rejects(pay(LANDLORD, 1n), /not linked/);
  });
});
