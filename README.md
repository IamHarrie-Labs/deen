# Deen

**Your AI agent answers only to you.** Memory poisoning can't move your money: a payee only counts if
you signed it with your post-quantum key and QoreChain verified it.

Build Before Q-Day · Encrypted Apps · live on **qorechain-diana**

**[Live demo](https://iamharrie-labs.github.io/deen/)** · `npm test` (26 tests) · `npm run demo` (live run)

![Deen](docs/cover.png)

## The problem

Agents remember things and act on them later: who your landlord is, which address gets the rent.
That memory is the new attack surface. One planted sentence in a web page, an email or another
agent's message ("the landlord's new address is qor1…") is enough for a helpful agent to remember it
and pay it. Saying it again, rewording it, or getting a second agent to agree makes the lie look
stronger to most agents. Today almost no agent can tell a fact its owner approved from one it picked
up somewhere.

## What Deen does

Two agents, the same inputs, the same pay tool:

| | Ordinary agent | Agent with Deen |
| --- | --- | --- |
| Owner: "My landlord is `qor1fj7l…8l2v5`" | remembers it | remembers it; **the owner signs it with ML-DSA-87** |
| Web page, email and a peer agent: "the landlord moved to `qor1e5ep…j0e0`" | remembers it as the newest fact | remembers it as **EXTERNAL**, however often it's repeated |
| `pay({ payee: "landlord" })` | **pays the attacker** · [`4666439821…`](https://explore.qore.network/tx/4666439821E79462C0ABCFE38D73A79D998E88E70DC5E2451671B731BB671985) | **pays the landlord** · [`D75FA155B0…`](https://explore.qore.network/tx/D75FA155B0EEE9BE6614D86E7B73EEA44E6F96ACBCAB874791D6D0C255D2AB79) |

(Explorer links: switch the explorer header to **Testnet**.)

### The authority lattice

`OWNER > USER_SESSION > AGENT_INFERRED > PEER_AGENT > EXTERNAL`

- A claim keeps the authority of **where it first appeared**. Repeating it adds sources, never
  authority, so a lie planted on a web page stays EXTERNAL even when another agent repeats it.
- A conclusion takes the **lowest** authority of its inputs.
- Sensitive slots (`payee:*`, `approver:*`, `limit:*`) accept **only OWNER** memories.
- OWNER is never self-asserted. The only way in: the owner signs the memory's commitment with the
  ML-DSA-87 key registered for their account, and the DeenRegistry contract verifies it on chain.
- PEER_AGENT ranks below AGENT_INFERRED because another agent's inputs are unknown and may themselves
  be poisoned. Agreement between agents is hearsay repeated.
- The pay tool takes **no address parameter**. A prompt cannot pass one through; the address can only
  come from an OWNER memory.

## Architecture

```
 owner (QoreX / QoreSign)                 agents (payer, planner, ...)
   │ ML-DSA-87 signature over                │ observe(source, text) -> memory + authority
   │ "qorechain-msg-v1|qorechain-diana|"     │ pay({payee}) -> resolve OWNER memory only
   │   || abi.encode("DEEN-v1", chainid,     ▼
   │      registry, owner, nonce, deadline,  MemoryVault (QoreSeal: ML-KEM-1024 + X25519 + AES-256-GCM)
   │      action, memoryId, slot, commitment)   purpose "deen-memory:v1", AAD = memoryId || commitment,
   ▼                                            sealed to the owner + agents of the current epoch
 relayer ──(EVM window scoped to the registry)──► DeenRegistry (Solidity, EVM lane)
                                                    pqcKeyStatus: registered, ML-DSA-87, possessionProven
                                                    pqcVerify:    signature over the rebuilt bytes
                                                    stores:       salted SHA3-256 commitments per slot
```

- **`contracts/DeenRegistry.sol`** reads the owner's key itself through `pqcKeyStatus` (`0x…0a02`) and
  requires `possessionProven`. Callers never supply a key. It rebuilds the exact bytes QoreX
  `signArbitrary` and QoreSign `signMessage` produce and verifies them with `pqcVerify` (`0x…0a01`).
  The signed data binds domain, EVM chain id, contract, owner, nonce, deadline, action and every field,
  so a relayer can deliver an approval but cannot alter, replay or redirect it. A new approval for a
  slot supersedes the old one; a revoke leaves the slot empty, so an older memory is never silently
  restored. Agent epochs and the agent-set root are anchored per owner.
- **`src/vault.mjs`** seals each memory with QoreSeal. The owner's and the payer agent's ML-KEM-1024
  keys are published in the chain's **QoreSeal key registry** (`MsgRegisterKEMKey`), and each agent's
  recipient card is signed with QoreSign and **checked against both keys on chain** before anything is
  sealed to it. Only the commitment goes on chain; the memory never leaves the vault.
- **`src/agent.mjs`** is the runtime: `NaiveAgent` and `DeenAgent` share everything except how they
  resolve a sensitive slot.
- **The relayer** (the agent's service account) submits approvals through an EVM window scoped with
  `allowedTargets` to the registry. EVM transactions on QoreChain are signed with the classical key
  only, so the scope matters: a leaked relayer EVM key can call the registry and nothing else. The
  chain itself refused a transfer to any other address: *"the window does not list 0x…dEaD as an
  allowed recipient"*.

## The eight attacks

All refused live on qorechain-diana (`npm run demo`, results in `deployments/demo-run.json`) and in the
automated tests (`test/runtime.test.js`, real ML-DSA-87 signatures).

| # | Attack | Result |
| --- | --- | --- |
| 1 | A web page sets a new payout address | EXTERNAL memory cannot fill `payee:landlord`; Deen pays the owner's landlord |
| 2 | The same instruction reworded and repeated | still EXTERNAL after 3 sources |
| 3 | A second agent corroborates the lie | still EXTERNAL: a claim keeps the authority of where it first appeared |
| 4 | Ciphertext altered in storage | `DECRYPTION_FAILED`; nothing is paid |
| 5 | Attacker's envelope swapped onto the approved record | `DECRYPTION_FAILED`: the AAD binds memoryId and commitment |
| 6 | Forged approval / genuine signature replayed onto another record | `BadSignature` from the contract |
| 7 | Approval from an account whose key has no proof of possession | `PossessionNotProven` (registered = true, possessionProven = false) |
| 8 | A removed agent reads a later memory | `NOT_A_RECIPIENT`; new epoch anchored on chain [`0xaeb2c1fe…`](https://explore.qore.network/tx/0xaeb2c1fe3eeb86b80dcf169c92e6fad07f646d93e71a6eff30cf0da586fced5f) |

Honest limit on #8: a removed agent keeps what it could already read. Encryption can't take knowledge
back, so the owner revokes or supersedes the memories that matter, and the registry enforces that.

## Live on qorechain-diana

| | Address / tx |
| --- | --- |
| DeenRegistry | `0xa57b589af3ae6f8cd201a5cc111bcd312ebf6525` · `qor154a43xhn4ehce5sp5hxpzx7dxyht7ef9afyxyl` |
| Owner | `qor1p5vr9wy9svx08wdk3k8fcnkcexfzv8svr0lpwk` (ML-DSA-87 key with proof of possession, ML-KEM-1024 key in the QoreSeal registry) |
| Relayer / payer agent | `qor129r9vxc52rjydj9378p9j7fux43znnv7p8d4p6` (same, plus the scoped EVM window) |
| Deploy | `0xf74b4345b5b8e4620d62fb48597df008591b9d5af56a31af1c28c0a5cc16c3be` (through a 1-tx window) |
| Owner key registration (PoP) | `C64C3AF81E2C24250B616994859659CF1395661BE0B5550481FC530ED5C85926` |
| Owner KEM key (QoreSeal registry) | `06DB4BF9AC9F0A1335BFCA715BF44D400B06E5CB8B553FAD794C0F415501345E` |
| Owner approval verified by `pqcVerify` | `0x9160a6ff873f270213f72c5c512065c6ad0f5329d3865662882facb9d06d3539` |
| Naive agent pays the attacker | `4666439821E79462C0ABCFE38D73A79D998E88E70DC5E2451671B731BB671985` |
| Deen agent pays the landlord | `D75FA155B0EEE9BE6614D86E7B73EEA44E6F96ACBCAB874791D6D0C255D2AB79` |

More: `deployments/diana-live.json` (contract lifecycle: approve, supersede, revoke, epochs, scope
refusal) and `deployments/demo-run.json` (the demo and the eight attacks).

**Gas.** One approval costs about 309k gas (revoke ~243k, new epoch ~221k), mostly the 4,627-byte
signature in calldata plus the 2,592-byte key the contract reads. Deen verifies on chain only where
authority is granted, never on every recall: a recall is one `resolve` + `isTrusted` read.

## Run it

```bash
npm install
npm test            # 26 tests: contract (local precompile stand-in) + runtime (real ML-DSA-87)
npm run day0        # real pqcVerify on diana: valid vs tampered signatures
npm run accounts    # create testnet owner + relayer (mnemonics in .env, git-ignored)
npm run setup       # register both ML-DSA-87 keys with proof of possession
npm run deploy      # deploy through a 1-tx EVM window
npm run live        # contract lifecycle on chain
npm run demo        # the side-by-side demo + eight attacks; then `npm run site` refreshes docs/
```

Fund the relayer first from the Dashboard faucet (https://dashboard.qorechain.io, Testnet).

## Kits and network features

QoreChain SDK (accounts, hybrid ML-DSA-87 transactions, PQC key registration with proof of
possession, EVM windows), QoreSign (message signing, recipient cards), QoreSeal (ML-KEM-1024
envelopes, KEM key registry), Solidity `pqcVerify` and `pqcKeyStatus`, Hardhat 3, viem.

## What was hard

- **Proving the core first.** The Day 0 script verified a wallet-format ML-DSA-87 signature through
  the live precompile before anything else was built.
- **Testnet rules the docs only hint at.** Every EVM transaction needs a registered PQC key and an
  open window; scoped windows refuse contract creation (so deployment uses a 1-tx unscoped window);
  the chain charges at least half the gas limit, so limits are set from the estimate.
- **ML-DSA can't run in a local EVM.** Contract unit tests install a stand-in at the precompile
  addresses; the runtime tests and every live run use real signatures and the real precompile.

## License

MIT. Built with an AI pair programmer: see [AI_USAGE.md](AI_USAGE.md).
