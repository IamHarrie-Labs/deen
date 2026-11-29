# How AI was used to build Deen

Deen was built with an AI coding agent (Claude, by Anthropic, running as Claude Code) as a pair
programmer. This file says what the AI did, what the human did, and how the AI's work was checked.

## What the AI did

- **Research.** Read the hackathon rules, the QoreChain docs (precompiles, QoreSign message signing,
  QoreSeal, EVM windows, the faucet) and the public pages of all 235 entries to find an unclaimed idea.
  It also probed the testnet directly, for example to confirm the SVM gateway still refused writes,
  which ruled out an earlier idea.
- **Design.** Drafted the authority lattice, the DeenRegistry signing format and the eight-attack
  threat model, then revised them after outside reviews pointed out mistakes (an EVM-to-SVM call that
  the chain cannot make, an overgeneralised claim about the message prefix).
- **Risk-first engineering.** Wrote the Day 0 script before anything else, to prove on the live chain
  that a QoreSign-format ML-DSA-87 signature verifies through `pqcVerify`.
- **Code.** Wrote the Solidity contract, the unit tests, the QoreSeal vault, the agent runtime, the
  deployment and demo scripts, the demo page and the cover.
- **Debugging against the real chain.** Found and handled testnet behaviour the docs only hint at:
  every EVM transaction needs a registered PQC key and an open window, scoped windows refuse contract
  creation, the chain charges at least half the gas limit, and the explorer remembers the network in a
  cookie.
- **Self-correction.** Caught a rule violation in its own code (a peer agent repeating a lie raised its
  authority) during a live run, and fixed the rule and the tests.

## What the human did

- Chose the problem (AI agent memory poisoning) and the category, and named the project.
- Made the scope and priority calls, approved each step, and reviewed the results.
- Did everything that needs a person: signing in, claiming test QOR from the faucet, registering for
  the hackathon, connecting X and QoreX, and recording the video.

## How the AI's work was checked

Nothing here relies on trusting the AI's word:

- 26 automated tests (`npm test`): 15 for the contract, 11 for the runtime including all eight attacks,
  with genuine ML-DSA-87 signatures.
- The Day 0 check and the live runs execute against the real precompiles on qorechain-diana. Their
  transaction hashes are in `deployments/` and the README, and anyone can look them up.
- The live demo is reproducible: `npm run demo` reruns it end to end.

## Where AI is part of the product

Deen exists to protect AI agents. The demo agents are deliberately scripted, not LLM-driven, so every
run gives the same, checkable result. The memory layer is model-agnostic: an LLM agent would use the
same `observe` and `pay` interface, and its pay tool would still take no address parameter.
