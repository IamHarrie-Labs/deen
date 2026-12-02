// The website's owner panel: the one message it hands to QoreX, checked offline.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { MsgSend } from "cosmjs-types/cosmos/bank/v1beta1/tx";
import { validateQorexRequest, QOREX_REFUSED_TYPE_URLS } from "@qorechain/wallet-adapter";
import { toUqor, topUpMessage, RELAYER, CHAIN_ID } from "../web/owner-wallet.mjs";

const OWNER = "qor1p5vr9wy9svx08wdk3k8fcnkcexfzv8svr0lpwk";

describe("owner panel: relayer top-up through QoreX", () => {
  it("parses QOR amounts exactly and refuses bad ones", () => {
    assert.equal(toUqor("0.5"), 500_000n);
    assert.equal(toUqor("1.000001"), 1_000_001n);
    for (const bad of ["", "0", "-1", "1e3", "0.0000001", "6"]) assert.throws(() => toUqor(bad));
  });

  it("builds one MsgSend to the relayer that QoreX will accept", () => {
    const m = topUpMessage(OWNER, 500_000n);
    const req = validateQorexRequest({ chainId: CHAIN_ID, messages: [m], gasLimit: 200_000 });
    assert.equal(req.messages.length, 1);
    const d = MsgSend.decode(m.value);
    assert.deepEqual([d.fromAddress, d.toAddress, d.amount], [OWNER, RELAYER, [{ denom: "uqor", amount: "500000" }]]);
  });

  it("can't be used to change who may spend from the account", () => {
    assert.ok(QOREX_REFUSED_TYPE_URLS.includes("/qorechain.abstractaccount.v1.MsgUpdateSpendingRules"));
    assert.throws(() => validateQorexRequest({ chainId: CHAIN_ID, messages: [{ typeUrl: "/qorechain.abstractaccount.v1.MsgUpdateSpendingRules", value: new Uint8Array([1]) }] }));
  });
});
