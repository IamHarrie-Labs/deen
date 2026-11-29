import { defineChain } from "viem";
import { NET } from "./chain.mjs";

export const diana = defineChain({
  id: NET.evmChainId, name: "QoreChain diana", nativeCurrency: { name: "QOR", symbol: "QOR", decimals: 18 },
  rpcUrls: { default: { http: [NET.endpoints.evmRpc] } },
});
