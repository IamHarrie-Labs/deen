// What the MCP server and the owner CLI share: paths, the registry client and the vault on disk.
// Paths are absolute because MCP clients start the server from any working directory.
// This module derives keys from the relayer's mnemonic only; the owner's is used by
// scripts/owner.mjs alone. (On the demo machine both sit in the same .env: see the README.)
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createPublicClient, createWalletClient, http, toHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { deriveUnifiedAccount } from "@qorechain/sdk";
import { classicalKeyFromPrivate, parseAddress } from "@qorechain/qoresign";
import { deriveSealKeys, signRecipientCard } from "@qorechain/qoreseal";
import { resolveRecipient, fetchKemKey } from "@qorechain/qoreseal/network";
import { loadEnv } from "../accounts.mjs";
import { CHAIN_ID, REST, sendNative, openWindow } from "./chain.mjs";
import { diana } from "./diana.mjs";
import { OnchainRegistry } from "../../src/registry.mjs";
import { DeenAgent } from "../../src/agent.mjs";
import { fileStore } from "../../src/store.mjs";

export const ROOT = fileURLToPath(new URL("../..", import.meta.url));
export const env = { ...loadEnv(join(ROOT, ".env")), ...process.env };
export const DATA = resolve(ROOT, env.DEEN_DIR || ".deen");
export const OWNER_FILE = join(DATA, "owner.json"); // public: the owner's address and recipient card
const bytes = (h) => Uint8Array.from(Buffer.from(h.replace(/^0x/, ""), "hex"));

/** An account's ML-KEM keys plus a signed recipient card; publishes the KEM key once if missing. */
export async function sealIdentity(account, mnemonic) {
  const keys = deriveSealKeys({ mnemonic, index: 0 });
  const onchain = await fetchKemKey({ rest: REST, address: account.cosmos });
  let tx;
  if (!onchain.registered || toHex(onchain.publicKey) !== toHex(keys.mlkemPublicKey)) {
    tx = (await sendNative(account, [{ typeUrl: "/qorechain.pqc.v1.MsgRegisterKEMKey", value: { sender: account.cosmos, algorithmId: 2, publicKey: keys.mlkemPublicKey } }])).transactionHash;
  }
  const card = signRecipientCard({ chainId: CHAIN_ID, address: account.cosmos, keys, classicalKey: classicalKeyFromPrivate(bytes(account.privateKey), "eth_secp256k1"), pqKey: account.pqc });
  return { keys, card, tx };
}

/** Verify a recipient card against both keys the account has on chain. */
export const recipientFor = (card) => resolveRecipient({ rest: REST, chainId: CHAIN_ID, address: card.address, card });

export async function context() {
  if (!env.DEEN_RELAYER_MNEMONIC) throw new Error("no .env: run npm run accounts, then npm run setup");
  if (!existsSync(OWNER_FILE)) throw new Error("the owner is not set up: run npm run owner -- init");
  const ownerFile = JSON.parse(readFileSync(OWNER_FILE, "utf8"));
  const relayer = await deriveUnifiedAccount(env.DEEN_RELAYER_MNEMONIC);
  const dep = JSON.parse(readFileSync(join(ROOT, "deployments", "diana.json"), "utf8"));
  const pub = createPublicClient({ chain: diana, transport: http() });
  const wallet = createWalletClient({ chain: diana, transport: http(), account: privateKeyToAccount(relayer.privateKey) });
  const registry = new OnchainRegistry({ address: dep.DeenRegistry, publicClient: pub, walletClient: wallet, chainId: CHAIN_ID });

  // Who must sign approvals: a QoreX wallet if configured, otherwise the scripted owner.
  const qorex = env.DEEN_QOREX_OWNER ? parseAddress(env.DEEN_QOREX_OWNER) : null;
  const approver = parseAddress(qorex ? qorex.bech32 : ownerFile.card.address);
  const owner = { cosmos: approver.bech32, evm: approver.hex };

  const payer = await sealIdentity(relayer, env.DEEN_RELAYER_MNEMONIC);
  const ownerRecipient = await recipientFor(ownerFile.card);
  const store = fileStore({
    path: join(DATA, qorex ? `vault-${owner.cosmos}.json` : "vault.json"),
    chainId: CHAIN_ID, ownerEvm: owner.evm, registryAddress: dep.DeenRegistry,
    ownerRecipient, agents: { payer: await recipientFor(payer.card) },
  });

  /** Relay an owner approval through an EVM window scoped to the registry (opened when needed). */
  function submitApproval(memory, signFn) {
    const signThenOpen = async (...args) => {
      const signature = await signFn(...args);
      // opened after signing, so a slow owner cannot outlast the window
      await openWindow(relayer, { blocks: 200, maxTxs: 3, maxValueUqor: 3_000_000n, allowedTargets: [dep.DeenRegistry] });
      return signature;
    };
    return DeenAgent.approve({ registry, signFn: signThenOpen, ownerEvm: owner.evm, memory });
  }

  return { registry, relayer, owner, qorex: !!qorex, store, keys: payer.keys, submitApproval, rest: REST, chainId: CHAIN_ID };
}
