// Creates (once) the two testnet accounts Deen uses and prints their addresses.
//  - OWNER:   the human. Holds the ML-DSA-87 key whose signature is the only way a memory reaches
//             OWNER authority. Never sends EVM transactions; it only signs.
//  - RELAYER: the agent's service account. Deploys the registry and relays signed approvals through
//             an EVM window scoped to the registry. It cannot forge or alter an approval.
// Mnemonics are written to .env (git-ignored). Testnet only: never put mainnet funds on these.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { generateMnemonic, deriveUnifiedAccount } from "@qorechain/sdk";

export function loadEnv(path = ".env") {
  const env = {};
  if (existsSync(path)) for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m) env[m[1]] = m[2];
  }
  return env;
}

export async function accounts() {
  const env = loadEnv();
  if (!env.DEEN_OWNER_MNEMONIC || !env.DEEN_RELAYER_MNEMONIC) throw new Error("run: node scripts/accounts.mjs");
  return {
    owner: await deriveUnifiedAccount(env.DEEN_OWNER_MNEMONIC),
    relayer: await deriveUnifiedAccount(env.DEEN_RELAYER_MNEMONIC),
  };
}

if (import.meta.url === `file://${process.argv[1].replace(/\\/g, "/")}` || process.argv[1]?.endsWith("accounts.mjs")) {
  const env = loadEnv();
  if (!env.DEEN_OWNER_MNEMONIC || !env.DEEN_RELAYER_MNEMONIC) {
    env.DEEN_OWNER_MNEMONIC ??= generateMnemonic();
    env.DEEN_RELAYER_MNEMONIC ??= generateMnemonic();
    writeFileSync(".env", Object.entries(env).map(([k, v]) => `${k}=${v}`).join("\n") + "\n");
    console.log("created .env (testnet only, git-ignored)");
  }
  const { owner, relayer } = await accounts();
  for (const [name, a] of [["owner", owner], ["relayer", relayer]]) console.log(`${name.padEnd(8)} ${a.cosmos}  ${a.evm}`);
}
