export type HederaEnvironment = "testnet" | "mainnet";
export type UnichainEnvironment = "unichain-sepolia" | "unichain-mainnet";

export type OnboardingMode = "wallet" | "demo";

export type OnboardingStep = 1 | 2 | 3 | 4 | 5 | 6 | 7;

export type ConnectionLifecycleStatus =
  | "disconnected"
  | "connecting"
  | "connected"
  | "rejected"
  | "error";

export type HederaWalletId =
  | "hashpack"
  | "kabila"
  | "hedera-walletconnect"
  | "hedera-extension";

export type EvmWalletId =
  | "metamask"
  | "injected-eip6963"
  | "walletconnect-evm";

export interface HederaWalletConnection {
  connected: boolean;
  status: ConnectionLifecycleStatus;
  walletId: HederaWalletId | null;
  walletName: string | null;
  accountId: string | null;
  network: HederaEnvironment | null;
  sessionTopic: string | null;
  extensionId: string | null;
  verifiedOwnership: boolean;
  error: string | null;
}

export interface EvmWalletConnection {
  connected: boolean;
  status: ConnectionLifecycleStatus;
  walletId: EvmWalletId | null;
  walletName: string | null;
  address: string | null;
  chainId: number | null;
  networkName: string | null;
  providerRdns: string | null;
  error: string | null;
}

export interface ConnectedWallet {
  hedera: HederaWalletConnection;
  evm: EvmWalletConnection;
}

export interface NetworkConfiguration {
  id: string;
  family: "hedera" | "evm";
  name: string;
  shortName: string;
  environment: "testnet" | "mainnet";
  chainId: string;
  numericChainId?: number;
  hexChainId?: string;
  nativeCurrency: {
    symbol: string;
    name: string;
    decimals: number;
  };
  rpcOrMirrorUrl: string;
  explorerUrl: string;
  usdcAsset: {
    symbol: "USDC";
    identifier: string; // Hedera token ID (0.0.x) or ERC-20 address (0x...)
    decimals: number;
    label: string;
  };
}

export type AllowedExecutionNetwork = "hedera" | "unichain";

export type AllowedFinancialOperation =
  | "balance-read"
  | "quote-discovery"
  | "local-swap"
  | "settlement-transfer"
  | "cross-chain-transfer"
  | "evidence-purchase"
  | "audit-anchor";

export interface FinancialPolicy {
  maxPerOperationUsdc: number;
  maxDailySpendUsdc: number;
  maxCapitalExpenditureUsdc?: number;
  maxExecutionCostUsdc?: number;
  maxIntelligenceBudgetUsdc: number;
  maxSlippageBps?: number;
  minTreasuryReserveUsdc?: number;
  requireHumanApproval: boolean;
  allowedExecutionNetworks: AllowedExecutionNetwork[];
  allowedOperations: AllowedFinancialOperation[];
  allowCrossChainFunding: boolean;
  allowMixedFunding?: boolean;
  allowUniswapSourcing?: boolean;
  allowX402Evidence?: boolean;
  delegatedExecutionRequested?: boolean;
  executionPaused?: boolean;
  paidEvidencePaused?: boolean;
  boundAccountId: string | null;
}

export type DisplayCurrency = "USD" | "EUR" | "GBP";
export type SettlementAsset = "USDC" | "HBAR";

export interface TreasuryWorkspace {
  id: string;
  name: string;
  environment: HederaEnvironment;
  settlementNetwork: "hedera";
  settlementAccountId: string;
  defaultSettlementAsset: SettlementAsset;
  externalFundingNetwork?: "unichain";
  externalFundingEnvironment?: UnichainEnvironment;
  externalFundingAccountAddress?: string;
  displayCurrency: DisplayCurrency;
  mode: OnboardingMode;
  policy: FinancialPolicy;
  completedOnboarding: boolean;
  createdAt: string;
  updatedAt: string;
}

export type QueryDataStatus = "idle" | "loading" | "ready" | "unavailable" | "error";

export interface HederaTokenSummary {
  tokenId: string;
  symbol: string;
  balanceFormatted: string;
  decimals: number;
}

export interface HederaAccountInspection {
  accountId: string;
  network: HederaEnvironment;
  status: QueryDataStatus;
  existsOnNetwork: boolean | null;
  evmAddress: string | null;
  hbarBalance: string | null;
  usdcBalance: string | null;
  hbarTinybars?: string | null;
  usdcBaseUnits?: string | null;
  usdcAssociated: boolean | null;
  associatedTokenCount: number | null;
  otherTokens: HederaTokenSummary[];
  fetchedAt: string | null;
  error: string | null;
}

export interface UnichainAccountInspection {
  address: string;
  network: UnichainEnvironment;
  status: QueryDataStatus;
  nativeEthBalance: string | null;
  usdcBalance: string | null;
  nativeWei?: string | null;
  usdcBaseUnits?: string | null;
  fetchedAt: string | null;
  error: string | null;
}

export interface TreasuryConfigurationDraft {
  name: string;
  defaultSettlementAsset: SettlementAsset;
  displayCurrency: DisplayCurrency;
}

export interface OnboardingState {
  currentStep: OnboardingStep;
  mode: OnboardingMode;
  hederaEnvironment: HederaEnvironment;
  unichainEnvironment: UnichainEnvironment;
  unichainSkipped: boolean;
  hederaInspection: HederaAccountInspection | null;
  unichainInspection: UnichainAccountInspection | null;
  workspaceDraft: TreasuryConfigurationDraft;
  policyDraft: FinancialPolicy;
}

export interface WorkspaceStoreState {
  version: 1;
  activeWorkspaceId: string | null;
  workspaces: TreasuryWorkspace[];
}
