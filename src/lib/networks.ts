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

export const UNICHAIN_PROTOCOL_CONTRACTS: Record<
  UnichainEnvironment,
  {
    chainId: number;
    weth: `0x${string}`;
    usdc: `0x${string}`;
    usdt0: `0x${string}` | null;
    permit2: `0x${string}`;
    v3Factory: `0x${string}`;
    quoterV2: `0x${string}`;
    swapRouter02: `0x${string}`;
    universalRouter: `0x${string}`;
    v4PoolManager: `0x${string}` | null;
    v4StateView: `0x${string}` | null;
    v4Quoter: `0x${string}` | null;
  }
> = {
  "unichain-sepolia": {
    chainId: 1301,
    weth: "0x4200000000000000000000000000000000000006",
    usdc: "0x31d0220469e10c4e71834a79b1f276d740d3768f",
    usdt0: null,
    permit2: "0x000000000022d473030f116ddee9f6b43ac78ba3",
    v3Factory: "0x1f98431c8ad98523631ae4a59f267346ea31f984",
    quoterV2: "0x6dd37329a1a225a6fca658265d460423dcafbf89",
    swapRouter02: "0xd1aae39293221b77b0c71fbd6dcb7ea29bb5b166",
    universalRouter: "0xdf38f24fe153761634be942f9d859f3dba857e95",
    v4PoolManager: null,
    v4StateView: null,
    v4Quoter: null,
  },
  "unichain-mainnet": {
    chainId: 130,
    weth: "0x4200000000000000000000000000000000000006",
    usdc: "0x078d782b760474a361dda0af3839290b0ef57ad6",
    usdt0: "0x9151434b16b9763660705744891fa906f660ecc5",
    permit2: "0x000000000022d473030f116ddee9f6b43ac78ba3",
    v3Factory: "0x1f98400000000000000000000000000000000003",
    quoterV2: "0x385a5cf5f83e99f7bb2852b6a19c3538b9fa7658",
    swapRouter02: "0x73855d06de49d0fe4a9c42636ba96c62da12ff9c",
    universalRouter: "0xd1b797d92d87b688193a2b976efc8d577d204343",
    v4PoolManager: "0x1f98400000000000000000000000000000000004",
    v4StateView: "0x86e8631a016f9068c3f085faf484ee3f5fdee8f2",
    v4Quoter: "0xf885781cb68a0be66aa2ac7eda5fe72bde7da907",
  },
};

export const USDT0_CONTRACTS = {
  mainnet: {
    unichain: {
      network: "unichain-mainnet" as const,
      chainId: 130,
      eid: 30320,
      token: "0x9151434b16b9763660705744891fa906f660ecc5" as `0x${string}`,
      oft: "0xc07be8994d035631c36fb4a89c918cefb2f03ec3" as `0x${string}`,
      decimals: 6,
    },
    hedera: {
      network: "hedera-mainnet" as const,
      chainId: 295,
      eid: 30316,
      tokenId: "0.0.10282787",
      tokenEvm: "0x00000000000000000000000000000000009ce723" as `0x${string}`,
      oft: "0xe3119e23fc2371d1e6b01775ba312035425a53d6" as `0x${string}`,
      oftContractId: "0.0.10282786",
      decimals: 6,
    },
  },
} as const;

export const SAUCERSWAP_V2_MAINNET = {
  factory: "0.0.3946833",
  quoterV2: "0.0.3949424",
  swapRouter: "0.0.3949434",
} as const;

export const ERC8004_REGISTRIES = {
  mainnet: {
    chainId: 1,
    identityRegistry: "0x8004a169fb4a3325136eb29fa0ceb6d2e539a432" as `0x${string}`,
    reputationRegistry: "0x8004baa17c55a88189ae136b182e5fda19de9b63" as `0x${string}`,
    validationRegistry: null,
  },
  sepolia: {
    chainId: 11155111,
    identityRegistry: "0x8004a818bfb912233c491871b3d84c89a494bd9e" as `0x${string}`,
    reputationRegistry: "0x8004b663056a597dffe9eccc1965a193b7388713" as `0x${string}`,
    validationRegistry: "0x8004cb1bf31daf7788923b405b754f57aceb4272" as `0x${string}`,
  },
} as const;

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
