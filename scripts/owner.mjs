// The owner's side of Deen, run by a person in their own terminal, never by an agent.
//
//   npm run owner -- init                 publish the owner's recipient card (once)
//   npm run owner -- list                 memories that can be approved
//   npm run owner -- approve <memoryId>   read it, then sign it with the owner's ML-DSA-87 key
//
// On a real deployment the owner's mnemonic is not on the agent's machine at all: use QoreX
// (DEEN_QOREX_OWNER). This scripted owner exists so the demo can run on one computer.
import { mkdirSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { deriveUnifiedAccount } from "@qorechain/sdk";
import { env, DATA, OWNER_FILE, context, sealIdentity, recipientFor } from "./lib/context.mjs";
import { AUTHORITY_NAME, isSensitive } from "../src/authority.mjs";
import { ownerSign } from "../src/registry.mjs";

const [command, memoryId] = process.argv.slice(2);
if (!env.DEEN_OWNER_MNEMONIC) throw new Error("no .env: run npm run accounts, then npm run setup");
const owner = await deriveUnifiedAccount(env.DEEN_OWNER_MNEMONIC);

if (command === "init") {
  const id = await sealIdentity(owner, env.DEEN_OWNER_MNEMONIC);
  await recipientFor(id.card);
  mkdirSync(DATA, { recursive: true });
  writeFileSync(OWNER_FILE, JSON.stringify({ card: id.card }, null, 2) + "\n");
  console.log(`${id.tx ? "published the owner's ML-KEM-1024 key: " + id.tx + "\n" : ""}owner ${owner.cosmos}: recipient card verified against the chain and saved`);
} else if (command === "list" || command === "approve") {
  const c = await context();
  const vault = c.store.load();
  const ownerSeal = (await sealIdentity(owner, env.DEEN_OWNER_MNEMONIC)).keys; // the owner reads with their own keys
  if (command === "list") {
    const found = vault.readable(ownerSeal).filter((m) => isSensitive(m.slot));
    for (const m of found) console.log(`${m.memoryId}\n  ${m.slot} = ${m.text}\n  ${AUTHORITY_NAME[m.authority]} via ${m.sources.join(", ")}`);
    if (!found.length) console.log("nothing to approve yet");
  } else {
    if (c.qorex) throw new Error("DEEN_QOREX_OWNER is set: approve in QoreX instead");
    if (!process.stdin.isTTY) throw new Error("approve needs a person at an interactive terminal");
    const opened = vault.read(memoryId, ownerSeal);
    if (!opened.ok) throw new Error(`cannot open ${memoryId}: ${opened.error}`);
    const m = opened.memory;
    if (!isSensitive(m.slot)) throw new Error(`${m.slot} needs no approval`);
    let confirmed = false;
    const signFn = async (action, id, slot, commitment, deadline) => {
      const text = await c.registry.signingText(owner.evm, action, id, slot, commitment, deadline);
      console.log(`\n  ${m.slot}\n  ${m.text}\n  first seen as ${AUTHORITY_NAME[m.authority]} via ${m.sources.join(", ")}\n\n${text}\n`);
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      confirmed = (await rl.question(`Check the value above. Type "yes" to sign it: `)).trim() === "yes";
      rl.close();
      if (!confirmed) throw new Error("not signed");
      return ownerSign(c.registry, owner, action, id, slot, commitment, deadline);
    };
    try {
      const r = await c.submitApproval(m, signFn);
      console.log(`approved on chain: ${r.tx} (gas ${r.gasUsed})`);
    } catch (e) {
      if (confirmed || e.message !== "not signed") throw e;
      console.log("not signed; nothing was sent");
    }
  }
} else {
  console.log("usage: npm run owner -- init | list | approve <memoryId>");
}
