// A tiny local server that lets a real wallet be the owner. The agent asks for an approval; the page
// (owner-app/index.html) shows the owner the exact approval text and asks QoreX to sign it with
// signArbitrary. The ML-DSA-87 half of that signature goes to the relayer, which submits it to
// DeenRegistry. The contract, not this server, decides whether the signature is good: the server
// only pre-checks it with QoreSign against the key on chain so the owner gets a clear error early.
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { verifyMessageWithChain } from "@qorechain/qoresign/network";
import { pqSignatureHex } from "./registry.mjs";

const PAGE = fileURLToPath(new URL("../owner-app/index.html", import.meta.url));
// QoreChain's own QoreX detection helpers, served to the page as an ES module.
const QOREX_TYPES = fileURLToPath(import.meta.resolve("@qorechain/qorex-types"));
const ACTION_WORD = { 1: "Approve this memory", 2: "Revoke this memory", 3: "Change which agents can read your memories" };

export function startApprovalServer({ port = 5179, rest, chainId, registry, owner }) {
  const queue = []; // { id, action, memoryId, slotName, commitment, deadline, text, preview, resolve, reject }
  let seq = 0;

  const server = createServer(async (req, res) => {
    const json = (code, body) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
    try {
      if (req.method === "GET" && (req.url === "/" || req.url.startsWith("/?"))) {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        return res.end(readFileSync(PAGE));
      }
      if (req.method === "GET" && req.url === "/vendor/qorex-types.js") {
        res.writeHead(200, { "content-type": "text/javascript; charset=utf-8" });
        return res.end(readFileSync(QOREX_TYPES));
      }
      if (req.method === "GET" && req.url === "/api/request") {
        const r = queue[0];
        return json(200, r ? { id: r.id, chainId, owner: owner.cosmos, title: ACTION_WORD[r.action], slotName: r.slotName, preview: r.preview, text: r.text } : { id: null, owner: owner.cosmos, chainId });
      }
      if (req.method === "POST" && req.url === "/api/signature") {
        const body = JSON.parse(await new Promise((ok) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => ok(b)); }));
        const r = queue.find((x) => x.id === body.id);
        if (!r) return json(404, { error: "no such request" });
        if (body.signer !== owner.cosmos) return json(400, { error: `QoreX is on ${body.signer}, but the owner is ${owner.cosmos}` });
        try {
          await verifyMessageWithChain({ rest, chainId, signer: owner.cosmos, data: r.text, signature: body.signature });
        } catch (e) {
          return json(400, { error: `signature does not verify against your key on chain: ${e.code ?? ""} ${e.message}` });
        }
        queue.splice(queue.indexOf(r), 1);
        r.resolve(pqSignatureHex(body.signature));
        return json(200, { ok: true });
      }
      json(404, { error: "not found" });
    } catch (e) {
      json(500, { error: e.message });
    }
  });
  let failed = null;
  server.on("error", (e) => {
    failed = new Error(`the approval page could not start on port ${port}: ${e.message}`);
    for (const r of queue.splice(0)) r.reject(failed);
  });
  server.listen(port, "127.0.0.1"); // this machine only

  return {
    url: `http://localhost:${port}/`,
    /** Ask the owner to sign; resolves with the ML-DSA-87 signature (0x hex) once QoreX signs. */
    async sign(action, memoryId, slotName, commitment, deadline, preview = "") {
      const text = await registry.signingText(owner.evm, action, memoryId, slotName, commitment, deadline);
      if (failed) throw failed;
      return new Promise((resolve, reject) => queue.push({ id: ++seq, action, memoryId, slotName, commitment, deadline, text, preview, resolve, reject }));
    },
    close: () => server.close(),
  };
}
