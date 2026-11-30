// The vault on disk. The file holds QoreSeal ciphertext, commitments and slot names only. It is not
// trusted: editing it can destroy or add memories, but an altered record fails to open, and nothing
// in it can reach OWNER authority, which only the chain grants.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { MemoryVault } from "./vault.mjs";

const VERSION = 1;

export function fileStore({ path, chainId, ownerEvm, registryAddress, ownerRecipient, agents }) {
  const binding = { version: VERSION, chainId, owner: ownerEvm.toLowerCase(), registry: registryAddress.toLowerCase() };
  return {
    path,
    load() {
      const vault = new MemoryVault({ chainId, owner: { id: "owner", recipient: ownerRecipient } });
      for (const [id, recipient] of Object.entries(agents)) vault.addAgent(id, recipient);
      if (!existsSync(path)) return vault;
      const file = JSON.parse(readFileSync(path, "utf8"));
      for (const [k, v] of Object.entries(binding)) {
        if (file[k] !== v) throw new Error(`${path} was written for a different ${k} (${file[k]}, expected ${v}); move it aside to start a new vault`);
      }
      return vault.load(file);
    },
    save(vault) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path + ".tmp", JSON.stringify({ ...binding, ...vault.toJSON() }, null, 2) + "\n");
      renameSync(path + ".tmp", path); // a crash mid-write never leaves half a vault
    },
  };
}
