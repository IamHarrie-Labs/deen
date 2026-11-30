// Deen as an MCP server over stdio: npm run mcp (see "Use Deen from Claude" in the README).
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { parseAddress } from "@qorechain/qoresign";
import { createTools, buildServer } from "./mcp-tools.mjs";
import { terminalApprovals, walletApprovals } from "./approvals.mjs";
import { startApprovalServer } from "./approval-server.mjs";
import { context } from "../scripts/lib/context.mjs";
import { sendNative, bankSendMsg } from "../scripts/lib/chain.mjs";

console.log = console.error; // stdout carries the protocol

async function connect() {
  const c = await context();
  let approvals = terminalApprovals();
  if (c.qorex) {
    const server = startApprovalServer({ rest: c.rest, chainId: c.chainId, registry: c.registry, owner: c.owner });
    process.stdin.once("end", () => server.close()); // free the port when the client goes away
    approvals = walletApprovals({ server, submit: c.submitApproval });
  }
  const payFn = async (to, amount) => {
    parseAddress(to); // throws on anything that is not a well-formed account address
    return (await sendNative(c.relayer, [bankSendMsg(c.relayer.cosmos, to, amount)])).transactionHash;
  };
  return createTools({ store: c.store, keys: c.keys, registry: c.registry, ownerEvm: c.owner.evm, payFn, approvals });
}

// Connect to the chain on the first tool call, so the MCP handshake never waits on the network.
let ready;
const call = (name) => async (args) => {
  ready ??= connect().catch((e) => { ready = undefined; throw e; });
  return (await ready)[name](args);
};
const tools = Object.fromEntries(["remember", "recall", "request_approval", "pay"].map((n) => [n, call(n)]));

await buildServer(tools).connect(new StdioServerTransport());
console.error("deen MCP server ready (qorechain-diana testnet)");
