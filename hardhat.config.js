import hardhatToolboxViemPlugin from "@nomicfoundation/hardhat-toolbox-viem";
import { configVariable, defineConfig } from "hardhat/config";

export default defineConfig({
  plugins: [hardhatToolboxViemPlugin],
  solidity: {
    version: "0.8.28",
    settings: { optimizer: { enabled: true, runs: 200 }, evmVersion: "cancun" },
  },
  networks: {
    diana: {
      type: "http",
      chainType: "l1",
      url: "https://evm-testnet.qore.host",
      chainId: 9800,
      accounts: [configVariable("DEEN_DEPLOYER_KEY")],
    },
  },
});
