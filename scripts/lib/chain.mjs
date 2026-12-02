// Small helpers over @qorechain/sdk for the Deen scripts (qorechain-diana testnet).
import { StargateClient } from "@cosmjs/stargate";
import {
  EthNativeSigner, getNetwork, buildRegisterPqcKeyMsg, signProofOfPossession, openEvmWindowMsg,
  fetchEvmWindow, fetchPqcStatus,
} from "@qorechain/sdk";

export const NET = getNetwork("testnet");
export const REST = NET.endpoints.rest;
export const CHAIN_ID = NET.chainId;
const GAS_PRICE_UQOR = 0.1; // minimum_gas_price on diana, 29 Nov 2026

const hex = (h) => Uint8Array.from(Buffer.from(h.replace(/^0x/, ""), "hex"));

async function restJson(path) {
  const r = await fetch(REST + path, { headers: { "user-agent": "deen-scripts" } });
  const body = await r.json();
  if (!r.ok) throw Object.assign(new Error(`${path}: ${JSON.stringify(body)}`), { status: r.status, body });
  return body;
}

export async function balanceUqor(address) {
  const b = await restJson(`/cosmos/bank/v1beta1/balances/${address}`);
  return BigInt(b.balances.find((c) => c.denom === "uqor")?.amount ?? "0");
}

export async function accountSeq(address) {
  const { account } = await restJson(`/cosmos/auth/v1beta1/accounts/${address}`);
  const base = account.base_account ?? account;
  return { accountNumber: BigInt(base.account_number), sequence: BigInt(base.sequence ?? 0) };
}

let transport;
async function getTransport() {
  return (transport ??= await StargateClient.connect(NET.endpoints.rpc));
}

/** Sign (hybrid unless classical) and broadcast native-lane messages from a unified account. */
export async function sendNative(account, messages, { classical = false, gas = 500_000 } = {}) {
  const signer = new EthNativeSigner(account, { signMode: classical ? "classical" : "hybrid", rest: REST });
  const seq = await accountSeq(account.cosmos);
  const fee = { amount: [{ denom: "uqor", amount: String(Math.ceil(gas * GAS_PRICE_UQOR)) }], gas: String(gas) };
  const res = await signer.signAndBroadcast(await getTransport(), { chainId: CHAIN_ID, ...seq, fee, messages });
  if (res.code !== 0) throw new Error(`tx ${res.transactionHash} failed code ${res.code}: ${res.rawLog}`);
  return res;
}

export async function pqcStatus(address) {
  return fetchPqcStatus({ rest: REST, address }).catch(() => null);
}

/** Register the account's ML-DSA-87 key with a proof of possession (once). */
export async function registerPqcKey(account) {
  const proofOfPossession = signProofOfPossession({ chainId: CHAIN_ID, account: account.cosmos, keypair: account.pqc, algorithmId: 1 });
  const msg = buildRegisterPqcKeyMsg(account.cosmos, {
    pqcKeypair: account.pqc, ecdsaPubkey: hex(account.publicKey), proofOfPossession,
  });
  return sendNative(account, [msg], { classical: true });
}

/** Open an EVM authorization window. Pass allowedTargets to scope it to given contracts. */
export async function openWindow(account, { blocks = 600, maxTxs = 10, maxValueUqor = 5_000_000n, allowedTargets } = {}) {
  const msg = openEvmWindowMsg({ sender: account.cosmos, blocks, maxTxs, maxValue: maxValueUqor.toString(), allowedTargets });
  return sendNative(account, [msg]);
}

export const evmWindow = (address) => fetchEvmWindow({ rest: REST, address });

export function bankSendMsg(from, to, uqor, denom = "uqor") {
  return { typeUrl: "/cosmos.bank.v1beta1.MsgSend", value: { fromAddress: from, toAddress: to, amount: [{ denom, amount: String(uqor) }] } };
}
