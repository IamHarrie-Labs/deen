// How an approval request reaches the owner. Neither route lets the caller sign: one only prints
// what the owner has to run themselves, the other waits for a signature from the owner's wallet.

/** The scripted (demo) owner: they review and sign in their own terminal. */
export function terminalApprovals() {
  return {
    async request(memory) {
      return {
        status: "waiting_for_owner",
        next: `Only the owner can approve this. Ask them to run, in their own terminal in the deen folder: npm run owner -- approve ${memory.memoryId}`,
      };
    },
  };
}

/**
 * A real QoreX owner. Returns at once (MCP calls time out long before a human signs); the signature
 * is submitted when it arrives. One request at a time, because each signature covers the next nonce.
 */
export function walletApprovals({ server, submit }) {
  let current = null; // { memoryId, status, tx?, error?, expires }
  return {
    async request(memory) {
      const open = current?.status === "waiting_for_owner" || current?.status === "submitting";
      if (open && current.memoryId !== memory.memoryId) {
        throw new Error(`another approval (${current.memoryId}) is still open at ${server.url}`);
      }
      if (!current || current.memoryId !== memory.memoryId || current.status === "failed") {
        const job = (current = { memoryId: memory.memoryId, status: "waiting_for_owner" });
        submit(memory, async (action, memoryId, slot, commitment, deadline) => {
          const signature = await server.sign(action, memoryId, slot, commitment, deadline, memory.text);
          job.status = "submitting";
          return signature;
        }).then(
          (r) => Object.assign(job, { status: "approved", tx: r.tx }),
          (e) => Object.assign(job, { status: "failed", error: e.shortMessage ?? e.message }),
        );
      }
      const { status, tx, error } = current;
      return { status, tx, error, next: status === "waiting_for_owner" ? `The owner must review and sign in QoreX at ${server.url}. Call request_approval again to check.` : undefined };
    },
  };
}
