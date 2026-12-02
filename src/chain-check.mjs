// A second opinion on every payment, from QoreChain's own MCP server (@qorechain/mcp).
//
// Deen's pay tool broadcasts a transaction and gets back a hash. Before it tells the model or the
// owner "paid", it asks a separate, read-only MCP server published by QoreChain to look that hash
// up on chain: did the transaction succeed, did the smart-account execution inside it succeed (a
// refused spend still lands in a code-0 transaction), is the amount and token the one Deen meant
// to send, and was the transaction signed with a hybrid secp256k1 + ML-DSA-87 signature?
//
// The QoreChain server never signs, holds keys or broadcasts, so adding it gives the agent no new
// power. It only makes the report harder to get wrong.
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const require = createRequire(import.meta.url);
const BIN = join(dirname(require.resolve("@qorechain/mcp/package.json")), "dist", "bin.js");

/** Check a get_transaction result against the payment Deen meant to make. Pure, so it's testable. */
export function checkPayment(tx, { amount, denom }) {
  const problems = [];
  if (!tx.success) problems.push(`transaction failed: ${tx.failure ?? "unknown reason"}`);
  if (tx.execution_failures?.length) problems.push(`execution refused on chain: ${JSON.stringify(tx.execution_failures)}`);
  const coins = (tx.messages ?? []).flatMap((m) => m.fields?.amount ?? []);
  if (!coins.some((c) => c.denom === denom && String(c.amount) === String(amount))) problems.push(`no transfer of ${amount} ${denom} in the transaction`);
  if (tx.security?.tier !== "pqc") problems.push(`not signed with a hybrid ML-DSA-87 signature (tier: ${tx.security?.tier ?? "none"})`);
  return {
    confirmed: problems.length === 0, by: "@qorechain/mcp get_transaction",
    height: tx.height ?? null, time: tx.time ?? null, signature: tx.security?.description ?? null,
    explorer: tx.explorer_url ?? null, problems,
  };
}

/** Start QoreChain's MCP server over stdio and return confirmTx(hash, { amount, denom }). */
export function qorechainMcp({ network = "testnet", tries = 8, waitMs = 2500 } = {}) {
  let client;
  const connect = async () => {
    if (client) return client;
    const c = new Client({ name: "deen", version: "0.1.0" });
    await c.connect(new StdioClientTransport({ command: process.execPath, args: [BIN, "--network", network], stderr: "ignore" }));
    return (client = c);
  };
  return {
    async confirmTx(hash, expected) {
      const c = await connect();
      let last = "not found";
      for (let i = 0; i < tries; i++) {
        const res = await c.callTool({ name: "get_transaction", arguments: { network, hash } });
        const text = res.content?.[0]?.text ?? "";
        if (!res.isError) return checkPayment(JSON.parse(text), expected);
        last = text; // usually "not found" while the transaction is being indexed
        await new Promise((r) => setTimeout(r, waitMs));
      }
      return { confirmed: false, by: "@qorechain/mcp get_transaction", problems: [`could not read the transaction: ${last.slice(0, 200)}`] };
    },
    close: () => client?.close(),
  };
}
