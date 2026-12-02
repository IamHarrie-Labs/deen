// The second opinion from QoreChain's MCP server (src/chain-check.mjs). The pure check runs on
// recorded get_transaction output; one test starts the real @qorechain/mcp server and lists its tools.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { checkPayment } from "../src/chain-check.mjs";

const FUSD = "erc20:0x97143B771D34ddb9130b807b135Ae675A5a963CA";
// get_transaction output for the recorded 50 fUSD rent payment (DEE998857D…), trimmed
const RENT = {
  hash: "DEE998857DE1D4247856479C3F86836F6BB9848D7054B3C4A4A563AAFEE3E024", height: "11155956", time: "2026-12-02T16:19:32Z",
  success: true, failure: null, execution_failures: [],
  messages: [{ type_url: "/qorechain.abstractaccount.v1.MsgExecuteCosmos", fields: { amount: [{ denom: FUSD, amount: "50000000" }] } }],
  security: { tier: "pqc", description: "Hybrid secp256k1 + ML-DSA-87 (FIPS 204) signature.", pqc_layer_count: 1 },
  explorer_url: "https://explore.qore.network/tx/DEE998857DE1D4247856479C3F86836F6BB9848D7054B3C4A4A563AAFEE3E024",
};

describe("second opinion from QoreChain's MCP server", () => {
  it("confirms the recorded fUSD rent payment", () => {
    const r = checkPayment(RENT, { amount: "50000000", denom: FUSD });
    assert.equal(r.confirmed, true);
    assert.equal(r.height, "11155956");
    assert.match(r.signature, /ML-DSA-87/);
  });

  it("does not confirm a refused smart-account spend, a different amount, or a classical-only signature", () => {
    const refused = { ...RENT, execution_failures: [{ index: 0, error: "spending limit exceeded" }] };
    assert.match(checkPayment(refused, { amount: "50000000", denom: FUSD }).problems.join(), /refused on chain/);
    assert.match(checkPayment(RENT, { amount: "60000000", denom: FUSD }).problems.join(), /no transfer of 60000000/);
    assert.match(checkPayment(RENT, { amount: "50000000", denom: "uqor" }).problems.join(), /no transfer/);
    const classical = { ...RENT, security: { tier: "classical" } };
    assert.match(checkPayment(classical, { amount: "50000000", denom: FUSD }).problems.join(), /hybrid ML-DSA-87/);
  });

  it("the real @qorechain/mcp server starts and offers get_transaction, and nothing that signs", async () => {
    const require = createRequire(import.meta.url);
    const bin = join(dirname(require.resolve("@qorechain/mcp/package.json")), "dist", "bin.js");
    const c = new Client({ name: "deen-test", version: "1" });
    await c.connect(new StdioClientTransport({ command: process.execPath, args: [bin, "--network", "testnet"], stderr: "ignore" }));
    const names = (await c.listTools()).tools.map((t) => t.name);
    await c.close();
    assert.ok(names.includes("get_transaction"));
    assert.ok(!names.some((n) => /sign|broadcast|send/.test(n)));
  });
});
