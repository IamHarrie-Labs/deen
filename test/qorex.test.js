// The owner's QoreX lane, tested with QoreChain's official QoreX wallet mock. The mock signs the way
// QoreX does (hybrid secp256k1 + ML-DSA-87, message signing v1), and the registry stand-in applies
// the contract's pqVerify rule, so this checks that a QoreX signature really approves a Deen memory.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createQorexMock, PUBLIC_TEST_MNEMONIC } from "@qorechain/qorex-wallet-mock";
import { getQorexNative, notSupportedYetMessage } from "@qorechain/qorex-types";
import { deriveCanonicalPqKey, verifyMessage } from "@qorechain/qoresign";
import { keccak256, toHex } from "viem";
import { pqSignatureHex, deadlineIn } from "../src/registry.mjs";
import { FakeRegistry } from "./helpers/fake-registry.mjs";

const CHAIN = "qorechain-diana";
const OWNER_EVM = "0x0d1832b885830cf3b9b68d8e9c4ed8c992261e0c";

function walletWindow(profile) {
  const win = Object.assign(new EventTarget(), { CustomEvent });
  createQorexMock({ profile }).install(win);
  return win;
}

/** What owner-app/index.html does when the owner presses "Sign with QoreX". */
async function signLikeTheOwnerPage(win, text) {
  globalThis.window = win;
  try {
    const q = getQorexNative();
    await q.enable(CHAIN);
    const key = await q.getKey(CHAIN);
    return { signer: key.bech32Address, signature: await q.signArbitrary(CHAIN, key.bech32Address, text) };
  } finally {
    delete globalThis.window;
  }
}

describe("QoreX owner signing", () => {
  it("a QoreX signature approves a memory under the contract's pqVerify rule", async () => {
    const win = walletWindow("planned");
    const registry = new FakeRegistry();
    const memoryId = keccak256(toHex("deen-test-qorex-approval"));
    const commitment = keccak256(toHex("landlord -> qor1...signed"));
    const deadline = deadlineIn(600);
    const text = await registry.signingText(OWNER_EVM, 1, memoryId, "payee:landlord", commitment, deadline);

    const { signer, signature } = await signLikeTheOwnerPage(win, text);
    const pq = deriveCanonicalPqKey({ mnemonic: PUBLIC_TEST_MNEMONIC, address: signer });
    registry.setKey(OWNER_EVM, pq.publicKey);

    // Both halves verify, the way the approval server pre-checks them.
    verifyMessage({ chainId: CHAIN, signer, data: text, signature, pqPublicKey: pq.publicKey, requirePq: true });

    // The ML-DSA-87 half is what goes to DeenRegistry.
    const sigHex = pqSignatureHex(signature);
    assert.equal((sigHex.length - 2) / 2, 4627);
    await registry.write("approve", [OWNER_EVM, memoryId, "payee:landlord", commitment, deadline, sigHex]);
    assert.deepEqual(await registry.resolve(OWNER_EVM, "payee:landlord"), { memoryId, commitment });
  });

  it("a QoreX signature over different text is rejected", async () => {
    const win = walletWindow("planned");
    const registry = new FakeRegistry();
    const memoryId = keccak256(toHex("deen-test-qorex-swap"));
    const commitment = keccak256(toHex("landlord -> qor1...signed"));
    const deadline = deadlineIn(600);
    const { signer, signature } = await signLikeTheOwnerPage(win, "Pay the landlord's new account, thanks!");
    registry.setKey(OWNER_EVM, deriveCanonicalPqKey({ mnemonic: PUBLIC_TEST_MNEMONIC, address: signer }).publicKey);
    await assert.rejects(
      registry.write("approve", [OWNER_EVM, memoryId, "payee:landlord", commitment, deadline, pqSignatureHex(signature)]),
      /BadSignature/,
    );
  });

  it("today's QoreX refuses message signing with the message the owner page looks for", async () => {
    const win = walletWindow("current");
    await assert.rejects(signLikeTheOwnerPage(win, "Deen approval"), (e) => e.message === notSupportedYetMessage("signArbitrary") || /signArbitrary not yet supported/.test(e.message));
  });
});
