// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @dev QoreChain PQC precompiles (active on qorechain-diana). Addresses must stay lowercase.
interface IQorePQC {
    function pqcVerify(bytes calldata pubkey, bytes calldata signature, bytes calldata message) external view returns (bool);
    function pqcKeyStatus(address account)
        external
        view
        returns (bool registered, uint8 algorithmId, bytes memory pubkey, bool possessionProven);
}

/// @title DeenRegistry
/// @notice On-chain record of the agent memories an owner has approved with their ML-DSA-87 key.
///
/// Deen keeps an AI agent from acting on poisoned memory. Agents may remember anything, but a
/// memory only reaches OWNER authority (and only OWNER memories may drive sensitive actions such
/// as "who do I pay") when the owner signs its commitment with the post-quantum key registered for
/// their account. This contract is the single source of that authority:
///
///  * it reads the owner's key itself from the chain's key registry (pqcKeyStatus), and requires
///    the key to be ML-DSA-87 and proven by a proof of possession. Callers never supply a key;
///  * it rebuilds the exact bytes a QoreSign / QoreX message signature covers,
///    "qorechain-msg-v1|<chainId>|" || data, and checks them with the pqcVerify precompile;
///  * the signed data binds domain, EVM chain id, this contract, owner, nonce, deadline, action and
///    every field of the record, so a relayer can submit an approval but cannot alter, replay or
///    redirect it;
///  * it stores only a salted commitment (SHA3-256 of the memory plus salt), never the memory.
///    The memory itself stays encrypted off chain with QoreSeal (ML-KEM-1024).
///
/// Anyone may relay a signed approval; the signature is the authorization.
contract DeenRegistry {
    IQorePQC internal constant PQC_VERIFY = IQorePQC(0x0000000000000000000000000000000000000a01);
    IQorePQC internal constant PQC_STATUS = IQorePQC(0x0000000000000000000000000000000000000a02);
    uint8 public constant ML_DSA_87 = 1;
    string public constant DOMAIN = "DEEN-v1";
    bytes32 public constant AGENTS_SLOT = keccak256("deen:agents");

    enum Action {
        None,
        Approve,
        Revoke,
        RotateAgents
    }

    struct Memory {
        address owner;
        uint64 approvedAt;
        uint64 revokedAt;
        bytes32 slot; // what the memory is about, e.g. keccak256("payee:landlord")
        bytes32 commitment; // SHA3-256(memory || salt)
        bytes32 supersededBy;
    }

    /// @notice "qorechain-msg-v1|" + Cosmos chain id + "|": the QoreSign message-signing domain.
    bytes public pqPrefix;
    string public cosmosChainId;

    mapping(address => uint256) public nonces;
    mapping(bytes32 => Memory) public memories;
    /// @notice owner => slot => the memory currently approved for that slot.
    mapping(address => mapping(bytes32 => bytes32)) public current;
    /// @notice owner => current agent epoch and the hash of the agent set allowed to read it.
    mapping(address => uint64) public agentEpoch;
    mapping(address => bytes32) public agentSetRoot;

    event Approved(address indexed owner, bytes32 indexed memoryId, bytes32 indexed slot, bytes32 commitment, bytes32 supersedes);
    event Revoked(address indexed owner, bytes32 indexed memoryId, bytes32 indexed slot);
    event AgentsRotated(address indexed owner, uint64 epoch, bytes32 agentSetRoot);

    error Expired();
    error KeyNotRegistered();
    error WrongAlgorithm(uint8 algorithmId);
    error PossessionNotProven();
    error BadSignature();
    error InvalidRecord();
    error MemoryExists();
    error UnknownMemory();
    error AlreadyRevoked();
    error BadEpoch();

    constructor(string memory cosmosChainId_) {
        cosmosChainId = cosmosChainId_;
        pqPrefix = abi.encodePacked("qorechain-msg-v1|", cosmosChainId_, "|");
    }

    // ------------------------------------------------------------------ writes

    /// @notice Record an owner-approved memory. If the slot already holds one, it is superseded.
    function approve(address owner, bytes32 memoryId, bytes32 slot, bytes32 commitment, uint256 deadline, bytes calldata signature)
        external
    {
        if (memoryId == 0 || slot == 0 || commitment == 0 || slot == AGENTS_SLOT) revert InvalidRecord();
        if (memories[memoryId].owner != address(0)) revert MemoryExists();
        _authorize(owner, Action.Approve, memoryId, slot, commitment, deadline, signature);

        bytes32 prev = current[owner][slot];
        if (prev != 0) memories[prev].supersededBy = memoryId;
        memories[memoryId] = Memory(owner, uint64(block.timestamp), 0, slot, commitment, 0);
        current[owner][slot] = memoryId;
        emit Approved(owner, memoryId, slot, commitment, prev);
    }

    /// @notice Withdraw approval. The slot is left empty: an older memory is never silently restored.
    function revoke(address owner, bytes32 memoryId, uint256 deadline, bytes calldata signature) external {
        Memory storage m = memories[memoryId];
        if (m.owner == address(0) || m.owner != owner) revert UnknownMemory();
        if (m.revokedAt != 0) revert AlreadyRevoked();
        _authorize(owner, Action.Revoke, memoryId, m.slot, m.commitment, deadline, signature);

        m.revokedAt = uint64(block.timestamp);
        if (current[owner][m.slot] == memoryId) delete current[owner][m.slot];
        emit Revoked(owner, memoryId, m.slot);
    }

    /// @notice Start a new agent epoch. Agents left out of the set cannot open memories sealed for it.
    function rotateAgents(address owner, uint64 epoch, bytes32 setRoot, uint256 deadline, bytes calldata signature) external {
        if (epoch != agentEpoch[owner] + 1 || setRoot == 0) revert BadEpoch();
        _authorize(owner, Action.RotateAgents, bytes32(uint256(epoch)), AGENTS_SLOT, setRoot, deadline, signature);
        agentEpoch[owner] = epoch;
        agentSetRoot[owner] = setRoot;
        emit AgentsRotated(owner, epoch, setRoot);
    }

    // ------------------------------------------------------------------ reads

    /// @notice True only for an approved, unrevoked, unsuperseded memory whose commitment matches.
    function isTrusted(bytes32 memoryId, bytes32 commitment) external view returns (bool) {
        Memory storage m = memories[memoryId];
        return m.owner != address(0) && m.revokedAt == 0 && m.supersededBy == 0 && m.commitment == commitment;
    }

    /// @notice The memory currently approved for an owner's slot (zero if none).
    function resolve(address owner, bytes32 slot) external view returns (bytes32 memoryId, bytes32 commitment) {
        memoryId = current[owner][slot];
        commitment = memories[memoryId].commitment;
    }

    /// @notice The data an owner signs (pass it to QoreX signArbitrary / QoreSign signMessage as-is).
    function signingData(address owner, Action action, bytes32 memoryId, bytes32 slot, bytes32 commitment, uint256 deadline)
        public
        view
        returns (bytes memory)
    {
        return abi.encode(
            DOMAIN, block.chainid, address(this), owner, nonces[owner], deadline, uint8(action), memoryId, slot, commitment
        );
    }

    // ------------------------------------------------------------------ internals

    function _authorize(
        address owner,
        Action action,
        bytes32 memoryId,
        bytes32 slot,
        bytes32 commitment,
        uint256 deadline,
        bytes calldata signature
    ) internal {
        if (block.timestamp > deadline) revert Expired();
        (bool registered, uint8 algorithmId, bytes memory pubkey, bool possessionProven) = PQC_STATUS.pqcKeyStatus(owner);
        if (!registered) revert KeyNotRegistered();
        if (algorithmId != ML_DSA_87) revert WrongAlgorithm(algorithmId);
        if (!possessionProven) revert PossessionNotProven();

        bytes memory message = bytes.concat(pqPrefix, signingData(owner, action, memoryId, slot, commitment, deadline));
        if (!PQC_VERIFY.pqcVerify(pubkey, signature, message)) revert BadSignature();
        unchecked {
            nonces[owner]++;
        }
    }
}
