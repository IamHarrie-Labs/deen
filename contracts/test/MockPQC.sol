// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @dev Local stand-in for the QoreChain PQC precompiles, installed with setCode at 0x...0a01 and
/// 0x...0a02 in unit tests only. ML-DSA-87 cannot run in the EVM, so the mock accepts a "signature"
/// equal to keccak256(pubkey || message). The real precompile is exercised by scripts/live-*.mjs on
/// qorechain-diana with real ML-DSA-87 signatures.
contract MockPQC {
    struct Status {
        bool registered;
        uint8 algorithmId;
        bytes pubkey;
        bool possessionProven;
    }

    mapping(address => Status) internal statuses;

    function setStatus(address account, bool registered, uint8 algorithmId, bytes calldata pubkey, bool possessionProven) external {
        statuses[account] = Status(registered, algorithmId, pubkey, possessionProven);
    }

    function pqcKeyStatus(address account) external view returns (bool, uint8, bytes memory, bool) {
        Status storage s = statuses[account];
        return (s.registered, s.algorithmId, s.pubkey, s.possessionProven);
    }

    function pqcVerify(bytes calldata pubkey, bytes calldata signature, bytes calldata message) external pure returns (bool) {
        return signature.length == 32 && bytes32(signature) == keccak256(bytes.concat(pubkey, message));
    }
}
