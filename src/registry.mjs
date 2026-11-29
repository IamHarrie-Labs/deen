// Client for the DeenRegistry contract, and the owner's ML-DSA-87 approval signature.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { pqSign, messagePqSignBytes } from "@qorechain/qoresign";

export const Action = Object.freeze({ Approve: 1, Revoke: 2, RotateAgents: 3 });
export const AGENTS_SLOT_NAME = "deen:agents";
const ACTION_WORD = { 1: "approve", 2: "revoke", 3: "rotate-agents" };
const ARTIFACT = fileURLToPath(new URL("../artifacts/contracts/DeenRegistry.sol/DeenRegistry.json", import.meta.url));
export const registryAbi = () => JSON.parse(readFileSync(ARTIFACT, "utf8")).abi;
const toHex = (b) => "0x" + Buffer.from(b).toString("hex");

/**
 * The approval text the owner reads in the wallet and signs. Must match
 * DeenRegistry.signingText byte for byte (the contract tests check this).
 */
export function approvalText({ owner, action, memoryId, slotName, commitment, registry, evmChainId, nonce, deadline }) {
  return [
    "Deen approval",
    `action: ${ACTION_WORD[action]}`,
    `slot: ${slotName}`,
    `memory: ${memoryId.toLowerCase()}`,
    `commitment: ${commitment.toLowerCase()}`,
    `owner: ${owner.toLowerCase()}`,
    `registry: ${registry.toLowerCase()}`,
    `chain: ${evmChainId}`,
    `nonce: ${nonce}`,
    `expires: ${deadline}`,
  ].join("\n");
}

export class OnchainRegistry {
  constructor({ address, publicClient, walletClient, chainId }) {
    Object.assign(this, { address, pub: publicClient, wallet: walletClient, chainId, abi: registryAbi() });
  }
  read(functionName, args = []) {
    return this.pub.readContract({ address: this.address, abi: this.abi, functionName, args });
  }
  async resolve(owner, slotName) {
    const [memoryId, commitment] = await this.read("resolve", [owner, slotName]);
    return /^0x0+$/.test(memoryId) ? null : { memoryId, commitment };
  }
  isTrusted(memoryId, commitment) {
    return this.read("isTrusted", [memoryId, commitment]);
  }
  signingText(owner, action, memoryId, slotName, commitment, deadline) {
    return this.read("signingText", [owner, action, memoryId, slotName, commitment, deadline]);
  }
  /** Submit a call through the relayer's (scoped) EVM window. Gas limit kept near the estimate. */
  async write(functionName, args) {
    const account = this.wallet.account;
    const est = await this.pub.estimateContractGas({ address: this.address, abi: this.abi, functionName, args, account });
    const hash = await this.wallet.writeContract({ address: this.address, abi: this.abi, functionName, args, gas: (est * 115n) / 100n });
    const r = await this.pub.waitForTransactionReceipt({ hash });
    if (r.status !== "success") throw new Error(`${functionName} reverted: ${hash}`);
    return { tx: hash, gasUsed: r.gasUsed };
  }
}

/**
 * A scripted owner's approval: ML-DSA-87 over QoreChain message-signing v1 bytes of the approval
 * text, exactly what QoreX signArbitrary(chainId, owner, text) produces for its ML-DSA half.
 */
export async function ownerSign(registry, ownerAccount, action, memoryId, slotName, commitment, deadline) {
  const text = await registry.signingText(ownerAccount.evm, action, memoryId, slotName, commitment, deadline);
  return toHex(pqSign(ownerAccount.pqc.secretKey, messagePqSignBytes(registry.chainId, text)));
}

/** The ML-DSA-87 half of a QoreX signArbitrary / QoreSign signMessage result, as 0x hex. */
export function pqSignatureHex(sig) {
  const b64 = sig?.pq?.signature ?? sig?.pqSignature ?? sig?.pq_signature;
  if (!b64) throw new Error("the wallet signature has no ML-DSA-87 part (is the account's PQC key registered?)");
  return toHex(Buffer.from(b64, "base64"));
}

export const deadlineIn = (seconds = 3600) => BigInt(Math.floor(Date.now() / 1000) + seconds);
