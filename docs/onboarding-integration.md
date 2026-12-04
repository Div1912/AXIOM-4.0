# AXIOM 4.0 — Phase 03.01 Wallet Connection & Treasury Onboarding Integration Guide

## Overview

Phase 03.01 implements the non-custodial wallet onboarding and treasury initialization pipeline at `/app/onboarding`, while preserving the existing 12-section landing experience and providing a clearly scoped Workspace-Ready state at `/app`.

## Wallet Compatibility Model

AXIOM separates native Hedera settlement wallets from optional EVM capital-sourcing wallets:

1. **Hedera Native Wallets (Primary Settlement)**
   - **SDK:** `@hashgraph/hedera-wallet-connect` (`DAppConnector`) + `@hiero-ledger/sdk` (`LedgerId`)
   - **Supported mechanisms:** Injected Hedera extensions (HashPack, Kabila) detected via `findExtensions`/`extensionQuery` and HIP-820 WalletConnect v2 pairing (`openModal`).
   - **Network IDs:** `hedera:testnet` (default) and `hedera:mainnet`.
   - **Verified Circle USDC Token IDs:**
     - Hedera Testnet: `0.0.429274` (6 decimals)
     - Hedera Mainnet: `0.0.456858` (6 decimals)
   - **Account Inspection:** Read-only queries to Hedera Mirror Node REST API (`/api/v1/accounts/{id}` and `/api/v1/accounts/{id}/tokens`). Missing USDC token association is flagged clearly without initiating any `TokenAssociateTransaction`.

2. **EVM / Unichain Wallets (Optional External Capital Sourcing)**
   - **SDKs:** EIP-6963 multi-wallet discovery + EIP-1193 (`MetaMask`, Rabby, Coinbase, etc.), `@walletconnect/ethereum-provider`, and `viem` (`createPublicClient`, `http`, `erc20Abi`).
   - **Network IDs:**
     - Unichain Sepolia (Testnet): Chain ID `1301` (`0x515`), RPC `https://sepolia.unichain.org`, USDC `0x31d0220469e10c4E71834a79b1f276d740d3768F`
     - Unichain Mainnet: Chain ID `130` (`0x82`), RPC `https://mainnet.unichain.org`, USDC `0x078d782b760474a361dda0af3839290b0ef57ad6`
   - **Skipping:** Users can skip Unichain setup cleanly for Hedera-only treasuries.

## Environment Variables

Copy `.env.example` to `.env.local` and set `NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID` to enable Hedera WalletConnect v2 / HashPack pairing and WalletConnect EVM QR flows. Injected EIP-6963 EVM wallets (such as MetaMask) work without a WalletConnect Project ID.

## Security & Storage Boundaries

- Non-sensitive workspace configurations are persisted in `localStorage` under `axiom.treasury.workspaces.v1` through the `WorkspaceStorageAdapter` abstraction (`src/lib/workspace-storage.ts`), ready to swap to an authenticated backend API in later phases.
- Private keys, recovery phrases, and unlimited token allowances are never requested or stored.
- Account changes detected via wallet events reset prior account verification and account-bound policy bindings rather than silently reusing another account's authorization.
