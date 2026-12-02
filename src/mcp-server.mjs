// Deen as an MCP server over stdio: npm run mcp (see "Use Deen from Claude" in the README).
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { parseAddress } from "@qorechain/qoresign";
import { createTools, buildServer } from "./mcp-tools.mjs";
import { terminalApprovals, walletApprovals } from "./approvals.mjs";
import { startApprovalServer } from "./approval-server.mjs";
import { receiptLog } from "./receipts.mjs";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fetchAuthNonce } from "@qorechain/sdk";
import { loadSessionKey, smartAccountPayFn } from "./smart-account.mjs";
import { tokenOf } from "./amount.mjs";
import { qorechainMcp } from "./chain-check.mjs";
import { context, DATA } from "../scripts/lib/context.mjs";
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
  // If the owner linked the agent's session key (npm run owner -- smart-account), pay from the
  // owner's account under the chain-enforced spending rule. Otherwise pay from the agent's own account.
  const sessionPath = join(DATA, "agent-session.json");
  const session = existsSync(sessionPath) ? loadSessionKey(sessionPath) : null;
  const linked = session && (await fetchAuthNonce({ rest: c.rest, address: c.owner.cosmos, pubkey: session.publicKey })).linked;
  const send = linked
    ? smartAccountPayFn({ rest: c.rest, chainId: c.chainId, owner: c.owner.cosmos, relayer: c.relayer.cosmos, session, broadcast: (msgs) => sendNative(c.relayer, msgs) })
    : async (to, amount, token) => (await sendNative(c.relayer, [bankSendMsg(c.relayer.cosmos, to, amount, tokenOf(token).denom)])).transactionHash;
  console.error(linked ? `paying from the owner's smart account ${c.owner.cosmos} (chain-enforced limits)` : "paying from the agent's own account");
  const payFn = async (to, amount, token = "QOR") => {
    parseAddress(to); // throws on anything that is not a well-formed account address
    return send(to, amount, token);
  };
  const receipts = receiptLog({ path: join(DATA, "receipts.jsonl"), signer: c.relayer.pqc, chainId: c.chainId, registry: c.registry.address, owner: c.owner.evm, agent: c.relayer.cosmos });
  const qorechain = qorechainMcp({ network: "testnet" });
  process.stdin.once("end", () => qorechain.close());
  return createTools({ store: c.store, keys: c.keys, registry: c.registry, ownerEvm: c.owner.evm, payFn, approvals, receipts, confirmTx: qorechain.confirmTx });
}

// Connect to the chain on the first tool call, so the MCP handshake never waits on the network.
let ready;
const call = (name) => async (args) => {
  ready ??= connect().catch((e) => { ready = undefined; throw e; });
  return (await ready)[name](args);
};
const tools = Object.fromEntries(["remember", "recall", "request_approval", "pay", "security_events"].map((n) => [n, call(n)]));

await buildServer(tools).connect(new StdioServerTransport());
console.error("deen MCP server ready (qorechain-diana testnet)");
