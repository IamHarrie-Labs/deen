// Client for the DeenRegistry contract, and the owner's ML-DSA-87 approval signature.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { pqSign, messagePqSignBytes } from "@qorechain/qoresign";

export const Action = Object.freeze({ Approve: 1, Revoke: 2, RotateAgents: 3 });
const ARTIFACT = fileURLToPath(new URL("../artifacts/contracts/DeenRegistry.sol/DeenRegistry.json", import.meta.url));
export const registryAbi = () => JSON.parse(readFileSync(ARTIFACT, "utf8")).abi;
const toHex = (b) => "0x" + Buffer.from(b).toString("hex");

export class OnchainRegistry {
  constructor({ address, publicClient, walletClient, chainId }) {
    Object.assign(this, { address, pub: publicClient, wallet: walletClient, chainId, abi: registryAbi() });
  }
  read(functionName, args = []) {
    return this.pub.readContract({ address: this.address, abi: this.abi, functionName, args });
  }
  async resolve(owner, slot) {
    const [memoryId, commitment] = await this.read("resolve", [owner, slot]);
    return /^0x0+$/.test(memoryId) ? null : { memoryId, commitment };
  }
  isTrusted(memoryId, commitment) {
    return this.read("isTrusted", [memoryId, commitment]);
  }
  signingData(owner, action, memoryId, slot, commitment, deadline) {
    return this.read("signingData", [owner, action, memoryId, slot, commitment, deadline]);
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
 * The owner's approval: ML-DSA-87 over QoreChain message-signing v1 bytes, exactly what
 * QoreX signArbitrary(chainId, owner, data) and QoreSign signMessage produce.
 */
export async function ownerSign(registry, ownerAccount, action, memoryId, slot, commitment, deadline) {
  const data = await registry.signingData(ownerAccount.evm, action, memoryId, slot, commitment, deadline);
  const msg = messagePqSignBytes(registry.chainId, Uint8Array.from(Buffer.from(data.slice(2), "hex")));
  return toHex(pqSign(ownerAccount.pqc.secretKey, msg));
}

export const deadlineIn = (seconds = 3600) => BigInt(Math.floor(Date.now() / 1000) + seconds);
