// Deploys DeenRegistry to qorechain-diana from the relayer account.
// Every EVM transaction on diana needs a registered PQC key and an open EVM window. A window scoped
// with allowedTargets refuses contract creation, so deployment uses a short unscoped window (1 tx);
// all later traffic goes through a window scoped to the registry (see live-demo.mjs).
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createPublicClient, createWalletClient, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { accounts } from "./accounts.mjs";
import { CHAIN_ID, NET, openWindow, evmWindow } from "./lib/chain.mjs";
import { diana } from "./lib/diana.mjs";


const { relayer } = await accounts();
const artifact = JSON.parse(readFileSync("artifacts/contracts/DeenRegistry.sol/DeenRegistry.json", "utf8"));
const pub = createPublicClient({ chain: diana, transport: http() });
const wallet = createWalletClient({ chain: diana, transport: http(), account: privateKeyToAccount(relayer.privateKey) });

const win = await openWindow(relayer, { blocks: 300, maxTxs: 1, maxValueUqor: 1_000_000n });
console.log("opened 1-tx deploy window, tx", win.transactionHash);
const hash = await wallet.deployContract({ abi: artifact.abi, bytecode: artifact.bytecode, args: [CHAIN_ID] });
const rcpt = await pub.waitForTransactionReceipt({ hash });
if (rcpt.status !== "success") throw new Error(`deploy failed ${hash}`);
console.log("DeenRegistry", rcpt.contractAddress, "deploy tx", hash, "gas used", rcpt.gasUsed);
console.log("window after deploy", JSON.stringify(await evmWindow(relayer.cosmos), (k, v) => (typeof v === "bigint" ? v.toString() : v)));

mkdirSync("deployments", { recursive: true });
writeFileSync("deployments/diana.json", JSON.stringify({
  network: CHAIN_ID, evmChainId: NET.evmChainId, DeenRegistry: rcpt.contractAddress, deployTx: hash,
  deployWindowTx: win.transactionHash, block: rcpt.blockNumber.toString(), relayer: relayer.cosmos, deployedAt: new Date().toISOString(),
}, null, 2) + "\n");
console.log("prefix on chain:", await pub.readContract({ address: rcpt.contractAddress, abi: artifact.abi, functionName: "cosmosChainId" }));
