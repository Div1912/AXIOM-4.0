import type {
  HederaEnvironment,
  NetworkConfiguration,
  UnichainEnvironment,
} from "@/types/onboarding";

export const HEDERA_NETWORKS: Record<HederaEnvironment, NetworkConfiguration> = {
  testnet: {
    id: "hedera-testnet",
    family: "hedera",
    name: "Hedera Testnet",
    shortName: "Hedera Testnet",
    environment: "testnet",
    chainId: "hedera:testnet",
    nativeCurrency: {
      symbol: "HBAR",
      name: "Hedera HBAR (Testnet)",
      decimals: 8,
    },
    rpcOrMirrorUrl:
      process.env.NEXT_PUBLIC_HEDERA_TESTNET_MIRROR ??
      "https://testnet.mirrornode.hedera.com",
    explorerUrl: "https://hashscan.io/testnet",
    usdcAsset: {
      symbol: "USDC",
      identifier: "0.0.429274",
      decimals: 6,
      label: "Circle USDC (Hedera Testnet)",
    },
  },
  mainnet: {
    id: "hedera-mainnet",
    family: "hedera",
    name: "Hedera Mainnet",
    shortName: "Hedera Mainnet",
    environment: "mainnet",
    chainId: "hedera:mainnet",
    nativeCurrency: {
      symbol: "HBAR",
      name: "Hedera HBAR",
      decimals: 8,
    },
    rpcOrMirrorUrl:
      process.env.NEXT_PUBLIC_HEDERA_MAINNET_MIRROR ??
      "https://mainnet.mirrornode.hedera.com",
    explorerUrl: "https://hashscan.io/mainnet",
    usdcAsset: {
      symbol: "USDC",
      identifier: "0.0.456858",
      decimals: 6,
      label: "Circle USDC (Hedera Mainnet)",
    },
  },
};

export const UNICHAIN_NETWORKS: Record<UnichainEnvironment, NetworkConfiguration> =
  {
    "unichain-sepolia": {
      id: "unichain-sepolia",
      family: "evm",
      name: "Unichain Sepolia",
      shortName: "Unichain Sepolia",
      environment: "testnet",
      chainId: "eip155:1301",
      numericChainId: 1301,
      hexChainId: "0x515",
      nativeCurrency: {
        symbol: "ETH",
        name: "Sepolia Ether",
        decimals: 18,
      },
      rpcOrMirrorUrl:
        process.env.NEXT_PUBLIC_UNICHAIN_SEPOLIA_RPC ??
        "https://sepolia.unichain.org",
      explorerUrl: "https://sepolia.uniscan.xyz",
      usdcAsset: {
        symbol: "USDC",
        identifier: "0x31d0220469e10c4E71834a79b1f276d740d3768F",
        decimals: 6,
        label: "Circle USDC (Unichain Sepolia)",
      },
    },
    "unichain-mainnet": {
      id: "unichain-mainnet",
      family: "evm",
      name: "Unichain Mainnet",
      shortName: "Unichain",
      environment: "mainnet",
      chainId: "eip155:130",
      numericChainId: 130,
      hexChainId: "0x82",
      nativeCurrency: {
        symbol: "ETH",
        name: "Ether",
        decimals: 18,
      },
      rpcOrMirrorUrl:
        process.env.NEXT_PUBLIC_UNICHAIN_MAINNET_RPC ??
        "https://mainnet.unichain.org",
      explorerUrl: "https://uniscan.xyz",
      usdcAsset: {
        symbol: "USDC",
        identifier: "0x078d782b760474a361dda0af3839290b0ef57ad6",
        decimals: 6,
        label: "Circle USDC (Unichain Mainnet)",
      },
    },
  };

export function getUnichainEnvFromChainId(
  chainId: number | null
): UnichainEnvironment | null {
  if (chainId === 1301) return "unichain-sepolia";
  if (chainId === 130) return "unichain-mainnet";
  return null;
}

export function getEvmChainLabel(chainId: number | null): string {
  if (chainId === null) return "Unknown Network";
  if (chainId === 130) return "Unichain Mainnet (130)";
  if (chainId === 1301) return "Unichain Sepolia (1301)";
  if (chainId === 1) return "Ethereum Mainnet (1)";
  if (chainId === 11155111) return "Ethereum Sepolia (11155111)";
  if (chainId === 295) return "Hedera EVM Mainnet (295)";
  if (chainId === 296) return "Hedera EVM Testnet (296)";
  return `Unsupported EVM Chain (${chainId})`;
}

export function isValidHederaAccountId(accountId: string): boolean {
  return /^\d+\.\d+\.\d+$/.test(accountId.trim());
}

export function formatShortAddress(address: string, lead = 6, tail = 4): string {
  if (address.length <= lead + tail + 3) return address;
  return `${address.slice(0, lead)}...${address.slice(-tail)}`;
}
