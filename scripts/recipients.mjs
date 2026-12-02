// Publishes the public recipient cards the website's sealing lab needs: docs/data/recipients.json.
//
//   npm run recipients
//
// A recipient card is public by design: an address, the SHA3 hash of its ML-KEM-1024 key, its X25519
// key, and a signature by the account's keys. The browser checks each card against the keys the
// chain holds (ML-KEM-1024 in the KEM registry, ML-DSA-87 in the PQC registry) before sealing to it.
// The owner's card comes from .deen/owner.json; the payer agent's card is signed here from .env.
// Nothing secret is written or printed.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { deriveUnifiedAccount } from "@qorechain/sdk";
import { classicalKeyFromPrivate } from "@qorechain/qoresign";
import { deriveSealKeys, signRecipientCard } from "@qorechain/qoreseal";
import { resolveRecipient } from "@qorechain/qoreseal/network";
import { loadEnv } from "./accounts.mjs";

const CHAIN_ID = "qorechain-diana";
const REST = "https://api-testnet.qore.host";
const env = { ...loadEnv(".env"), ...process.env };
if (!env.DEEN_RELAYER_MNEMONIC) throw new Error("no .env: run npm run accounts first");
if (!existsSync(".deen/owner.json")) throw new Error("no .deen/owner.json: run npm run owner -- init first");

const bytes = (h) => Uint8Array.from(Buffer.from(h.replace(/^0x/, ""), "hex"));
const owner = JSON.parse(readFileSync(".deen/owner.json", "utf8")).card;
const relayer = await deriveUnifiedAccount(env.DEEN_RELAYER_MNEMONIC);
const payer = signRecipientCard({
  chainId: CHAIN_ID, address: relayer.cosmos, keys: deriveSealKeys({ mnemonic: env.DEEN_RELAYER_MNEMONIC, index: 0 }),
  classicalKey: classicalKeyFromPrivate(bytes(relayer.privateKey), "eth_secp256k1"), pqKey: relayer.pqc,
});

// Check both cards against the chain exactly as the browser will, before publishing them.
for (const card of [owner, payer]) await resolveRecipient({ rest: REST, chainId: CHAIN_ID, address: card.address, card });

const json = (v) => JSON.stringify(v, (k, x) => (x instanceof Uint8Array ? Buffer.from(x).toString("base64") : typeof x === "bigint" ? x.toString() : x), 2);
writeFileSync("docs/data/recipients.json", json({
  chainId: CHAIN_ID, rest: REST,
  recipients: [
    { role: "owner", label: "The owner", card: owner },
    { role: "payer", label: "Deen's payer agent", card: payer },
  ],
}) + "\n");
console.log("wrote docs/data/recipients.json (both cards verified against the chain)");
