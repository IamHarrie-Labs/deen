# Deen

**Your AI agent answers only to you.** Post-quantum provenance for AI agent memory on QoreChain
(Build Before Q-Day, Encrypted Apps).

> Work in progress. The registry contract is live on qorechain-diana; the QoreSeal memory store,
> agent runtime and side-by-side payment demo are being built.

## The problem

Agents remember things and act on them. One planted sentence ("the landlord's new address is
0xEVIL…") in a web page, an email or another agent's message is enough for a helpful agent to
remember it and pay it later. Deen makes sure the facts that move money are the ones **you signed**
with your post-quantum key, and that nothing else (repetition, rewording, a second agent agreeing)
can promote a rumour to that level.

## How the registry works

`contracts/DeenRegistry.sol`

- The owner signs with **ML-DSA-87** using QoreChain message signing v1, the same bytes QoreX
  `signArbitrary` and QoreSign `signMessage` produce:
  `"qorechain-msg-v1|qorechain-diana|" || abi.encode("DEEN-v1", chainid, registry, owner, nonce, deadline, action, memoryId, slot, commitment)`.
- The contract reads the owner's key itself through **`pqcKeyStatus`** (`0x…0a02`) and requires
  `registered`, algorithm ML-DSA-87 and **`possessionProven`**. Callers never supply a key.
- It verifies the signature with **`pqcVerify`** (`0x…0a01`). A relayer can deliver an approval
  but cannot alter, replay or redirect it.
- Only a salted SHA3-256 commitment is stored. A new approval for a slot (e.g. `payee:landlord`)
  supersedes the old one; a revoke leaves the slot empty, so an older memory is never silently
  restored. Agent epochs and the agent-set root are anchored per owner.

Two accounts:

| Role | What it does | Address |
| --- | --- | --- |
| Owner | Only signs. Registered ML-DSA-87 key with proof of possession. | `qor1p5vr9wy9svx08wdk3k8fcnkcexfzv8svr0lpwk` |
| Relayer | The agent's service account. Deploys and relays through an EVM window **scoped to the registry**: if its key leaks, approvals can stop being delivered, but false ones can never be delivered and funds cannot go anywhere else. | `qor129r9vxc52rjydj9378p9j7fux43znnv7p8d4p6` |

## Live on qorechain-diana

| | |
| --- | --- |
| DeenRegistry | `0xa57b589af3ae6f8cd201a5cc111bcd312ebf6525` (`qor154a43xhn4ehce5sp5hxpzx7dxyht7ef9afyxyl`) |
| Deploy tx | `0xf74b4345b5b8e4620d62fb48597df008591b9d5af56a31af1c28c0a5cc16c3be` |
| Owner key registration (PoP) | `C64C3AF81E2C24250B616994859659CF1395661BE0B5550481FC530ED5C85926` |
| Relayer key registration (PoP) | `611BC0B4C567024B0DFC003F1F73A3176F7787E13ED7D1F4D06397841B58555C` |

`npm run live` (results in `deployments/diana-live.json`), real ML-DSA-87 signatures, real precompiles:

| Step | Result |
| --- | --- |
| Relayer opens an EVM window scoped to the registry | `DEEA21F1…6020F7` |
| Owner-signed approval verified by `pqcVerify` and recorded | `0xe2a2796b…215a3feb`, 308,850 gas |
| Relayer swaps in the attacker's commitment | refused: `BadSignature` |
| Replay of the used approval | refused: `BadSignature` |
| Forged signature (random bytes) | refused: `BadSignature` |
| Valid ML-DSA-87 signature from the wrong key (the relayer's) | refused: `BadSignature` |
| Altered memory text checked against the commitment | `isTrusted` = false |
| Owner approves a new landlord address | `0x2b19cdca…a504cb9f07`; old memory no longer trusted |
| Owner starts a new agent epoch | `0x6146c38a…8520d8` |
| Owner revokes the memory | `0xad1bcc8e…bf16e0`; slot empty |
| Relayer tries to send QOR anywhere else | refused by the chain: the window "does not list 0x…dEaD as an allowed recipient" |

One on-chain ML-DSA-87 check costs about 220k–310k gas per call here, mostly the calldata for a
4,627-byte signature plus the 2,592-byte key the contract reads. Deen verifies on chain only where
authority is granted, never on every recall.

## Run it

```bash
npm install
npm test            # 15 unit tests (precompiles replaced by a local stand-in)
npm run day0        # real pqcVerify on diana: valid vs tampered signatures
npm run accounts    # create testnet owner + relayer (mnemonics in .env, git-ignored)
npm run setup       # register both ML-DSA-87 keys with proof of possession
npm run deploy      # deploy through a 1-tx EVM window
npm run live        # the live run above
```

Fund the relayer first from the Dashboard faucet (https://dashboard.qorechain.io, testnet).

## Day 0 check

`npm run day0` signs a Deen approval with ML-DSA-87 in QoreSign's message format and checks it through
the live `pqcVerify` precompile: valid deterministic and hedged signatures are accepted; a flipped
message bit, a flipped signature bit, the wrong key and a missing prefix are rejected.

## License

MIT
