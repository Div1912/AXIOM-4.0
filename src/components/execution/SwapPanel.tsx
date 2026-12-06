"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { apiRequest } from "@/lib/supabase";
import { signHederaTransaction } from "@/lib/wallets/hedera-wallet";
import type { WalletRecord } from "@/types/finance";

// Compact SaucerSwap (HBAR → settlement asset) quote, authorization and settlement view. Every decision is made
// server-side; this component only displays server results and forwards explicit user actions.

type Capability = { id: string; status: string; detail: string };
type Hedera = { network: string; capabilities: Capability[]; liquidity: { available: boolean; reserveIn: string; reserveOut: string; router: string } | null };
type Quote = { protocol: string; mode: string; amountIn: string; maxAmountIn: string; expectedOut: string; minOut: string; outputDecimals: number; protocolFee: string;
  priceImpactBps: number; slippageBps: number; maxNetworkFee: string; expiresAt: string; simulation: { status: string; detail: string }; association: { detail: string } };
type QuoteResult = { strategyId: string; quote: Quote; checks: { check: string; passed: boolean; detail: string }[]; eligible: boolean };
type Execution = { executionId: string; lifecycle: string; transactionId: string; explorerUrl: string | null; received: string | null; fee: string | null; minOut: string;
  outputAsset: string; message: string | null; expiresAt: string };
type Authorized = { executionId: string; unsignedTransaction: string | null };

const BUTTON = "rounded-[4px] border border-white/15 bg-black/50 px-3 py-1.5 font-manrope text-xs text-white hover:border-[#AFDDFF]/60 hover:text-[#AFDDFF] disabled:opacity-50";
const LINE = "flex flex-wrap items-center gap-x-3 gap-y-1 rounded-[4px] border border-white/10 bg-black/40 px-3 py-2 font-mono-tabular text-[11px]";
const SWAP = "saucerswap.v1.swap_hbar_for_settlement_asset";
const PENDING = ["authorized", "submitting", "pending_confirmation", "reconciliation_required"];
const TONE: Record<string, string> = { confirmed: "text-[var(--axiom-success)]", failed: "text-[var(--axiom-danger)]", reconciliation_required: "text-[var(--axiom-warn)]" };

/** Exact base-unit formatting (no floating point). */
export function units(base: string | null, decimals: number) {
  if (base === null) return "—";
  const v = BigInt(base);
  const d = BigInt(10) ** BigInt(decimals);
  const frac = (v % d).toString().padStart(decimals, "0").replace(/0+$/, "");
  return `${v / d}${frac ? `.${frac}` : ""}`;
}
/** Decimal HBAR text to tinybars, rejecting more than 8 decimals. */
const tinybars = (hbar: string) => {
  const m = hbar.trim().match(/^(\d+)(?:\.(\d{1,8}))?$/);
  return m ? (BigInt(m[1]) * BigInt(100_000_000) + BigInt((m[2] ?? "").padEnd(8, "0") || "0")).toString() : null;
};

function useHedera(workspaceId: string) {
  const [data, setData] = useState<Hedera | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    void apiRequest<Hedera>(`/api/workspaces/${workspaceId}/hedera`).then((r) => ("data" in r ? setData(r.data) : setError(r.error.message)));
  }, [workspaceId]);
  return { data, error };
}

/** One-line SaucerSwap capability and liquidity status for Treasury, Strategy Lab, Intelligence and Trust Center. */
export function HederaDefiStatus({ workspaceId }: { workspaceId: string }) {
  const { data, error } = useHedera(workspaceId);
  if (error) return <div className={LINE}><span className="text-[var(--axiom-ink-secondary)]">HEDERA DEFI</span><span className="text-[var(--axiom-warn)]">{error}</span></div>;
  if (!data) return null;
  const swap = data.capabilities.find((c) => c.id === SWAP);
  return (
    <div className={LINE}>
      <span className="text-[var(--axiom-ink-secondary)]">HEDERA DEFI</span>
      <span className={data.liquidity?.available ? "text-[#AFDDFF]" : "text-white/70"}>
        SaucerSwap V1 · {data.liquidity?.available ? `pool ${units(data.liquidity.reserveIn, 8)} HBAR / ${units(data.liquidity.reserveOut, 6)} USDC` : "no liquidity observed"}
      </span>
      {swap && <span className="text-white/70">Swap {swap.status} · {swap.detail}</span>}
    </div>
  );
}

/** Execution Workspace: quote, explicit authorization, signing and verified settlement for one objective. */
export function SwapPanel({
  workspaceId,
  objectiveId,
  wallets,
  onSettled,
}: {
  workspaceId: string;
  objectiveId: string;
  wallets: WalletRecord[];
  onSettled?: () => void;
}) {
  const { data: hedera } = useHedera(workspaceId);
  const eligible = wallets.filter((w) => w.network.startsWith("hedera-") && w.role !== "read_only" && w.ownershipVerifiedAt);
  const [walletId, setWalletId] = useState(eligible[0]?.id ?? "");
  const [amount, setAmount] = useState("1");
  const [slippage, setSlippage] = useState(50);
  const [quote, setQuote] = useState<QuoteResult | null>(null);
  const [execution, setExecution] = useState<Execution | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const wallet = eligible.find((w) => w.id === walletId);
  const swap = hedera?.capabilities.find((c) => c.id === SWAP);
  const agentReady = swap?.status === "configured" && Boolean(wallet && swap.detail.includes(wallet.address));
  const base = `/api/workspaces/${workspaceId}`;

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(t);
  }, []);
  const settledNotifiedRef = useRef<string | null>(null);
  const poll = useCallback(async (id: string) => {
    const r = await apiRequest<Execution>(`${base}/executions/${id}`);
    if ("data" in r) {
      setExecution(r.data);
      if (r.data.lifecycle === "confirmed" && settledNotifiedRef.current !== r.data.executionId) {
        settledNotifiedRef.current = r.data.executionId;
        onSettled?.();
      }
    }
  }, [base, onSettled]);
  useEffect(() => {
    if (!execution || !PENDING.includes(execution.lifecycle) || execution.lifecycle === "authorized") return;
    const t = setTimeout(() => void poll(execution.executionId), 4_000);
    return () => clearTimeout(t);
  }, [execution, poll]);

  const run = async <T,>(step: () => Promise<T>) => {
    setBusy(true);
    setError(null);
    try {
      return await step();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Request failed.");
    } finally {
      setBusy(false);
    }
  };
  const requestQuote = () => run(async () => {
    const amountIn = tinybars(amount);
    if (!amountIn || amountIn === "0") throw new Error("Enter an HBAR amount with up to 8 decimals.");
    const r = await apiRequest<QuoteResult>(`${base}/swaps`, { objectiveId, walletId, amountIn, slippageBps: slippage });
    if ("error" in r) throw new Error(r.error.message);
    setExecution(null);
    setQuote(r.data);
  });
  const authorizeAndExecute = (mode: "agent" | "wallet") => run(async () => {
    if (!quote || !wallet) return;
    const auth = await apiRequest<Authorized>(`${base}/swaps/${quote.strategyId}/authorize`, { mode });
    if ("error" in auth) throw new Error(auth.error.message);
    await poll(auth.data.executionId);
    const signedTransaction = mode === "wallet"
      ? await signHederaTransaction(wallet.address, wallet.network === "hedera-mainnet" ? "mainnet" : "testnet", auth.data.unsignedTransaction!) : undefined;
    const r = await apiRequest<Execution>(`${base}/executions/${auth.data.executionId}`, signedTransaction ? { signedTransaction } : {});
    if ("error" in r) throw new Error(r.error.message);
    setExecution(r.data);
    if (r.data.lifecycle === "confirmed" && settledNotifiedRef.current !== r.data.executionId) {
      settledNotifiedRef.current = r.data.executionId;
      onSettled?.();
    }
  });

  const q = quote?.quote;
  const secondsLeft = q ? Math.max(0, Math.round((Date.parse(q.expiresAt) - now) / 1000)) : 0;
  const failed = quote?.checks.filter((c) => !c.passed) ?? [];
  return (
    <section aria-label="SaucerSwap execution" className="space-y-3 rounded-[6px] border border-white/12 bg-[#0B0E11]/80 p-4 text-xs backdrop-blur-md">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-display text-sm font-semibold text-white">Hedera Local Conversion</h2>
        <span className="font-mono-tabular text-[11px] text-[var(--axiom-ink-secondary)]">{swap ? `Swap ${swap.status}` : "Checking capability…"}</span>
      </div>
      {!eligible.length ? (
        <p className="text-[var(--axiom-ink-secondary)]">Add and verify a Hedera settlement or funding wallet to request a quote.</p>
      ) : (
        <div className="flex flex-wrap items-end gap-2">
          <label className="flex flex-col gap-1 text-[var(--axiom-ink-secondary)]">Wallet
            <select value={walletId} onChange={(e) => setWalletId(e.target.value)} className="rounded-[4px] border border-white/15 bg-black/60 px-2 py-1 text-white">
              {eligible.map((w) => <option key={w.id} value={w.id}>{w.address} · {w.role}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-[var(--axiom-ink-secondary)]">HBAR in
            <input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" className="w-24 rounded-[4px] border border-white/15 bg-black/60 px-2 py-1 text-white" />
          </label>
          <label className="flex flex-col gap-1 text-[var(--axiom-ink-secondary)]">Slippage (bps)
            <input type="number" min={0} max={1000} value={slippage} onChange={(e) => setSlippage(Number(e.target.value))}
              className="w-20 rounded-[4px] border border-white/15 bg-black/60 px-2 py-1 text-white" />
          </label>
          <button type="button" className={BUTTON} disabled={busy || swap?.status === "unavailable" || swap?.status === "unsupported"} onClick={() => void requestQuote()}>
            Get executable quote
          </button>
        </div>
      )}
      {q && quote && (
        <div className={`${LINE} flex-col items-start`}>
          <span className="text-white">{q.protocol} · {units(q.amountIn, 8)} HBAR → expected {units(q.expectedOut, q.outputDecimals)} · minimum {units(q.minOut, q.outputDecimals)} USDC</span>
          <span className="text-white/70">Protocol fee {units(q.protocolFee, 8)} HBAR · impact {q.priceImpactBps} bps · slippage {q.slippageBps} bps · max network fee {units(q.maxNetworkFee, 8)} HBAR</span>
          <span className="text-white/70">Simulation {q.simulation.status} · {q.association.detail} · {secondsLeft ? `valid ${secondsLeft}s` : "expired — requote"}</span>
          {failed.length > 0 && <span className="text-[var(--axiom-warn)]">Blocked by policy: {failed.map((c) => c.detail).join(" ")}</span>}
        </div>
      )}
      {quote?.eligible && secondsLeft > 0 && !execution && (
        <div className="flex flex-wrap gap-2">
          {agentReady && <button type="button" className={BUTTON} disabled={busy} onClick={() => void authorizeAndExecute("agent")}>Agent-Funded (≤5 HBAR) · Authorize &amp; Execute</button>}
          <button type="button" className={BUTTON} disabled={busy} onClick={() => void authorizeAndExecute("wallet")}>User-Wallet-Funded · Authorize &amp; Sign in Wallet</button>
          <span className="self-center text-[10px] text-[var(--axiom-ink-secondary)]">Explicit authorization required per quote; agent execution uses bounded Testnet funds only.</span>
        </div>
      )}
      {execution && (
        <div className={LINE}>
          <span className="text-[var(--axiom-ink-secondary)]">EXECUTION</span>
          <span className={TONE[execution.lifecycle] ?? "text-[#AFDDFF]"}>{execution.lifecycle.replaceAll("_", " ")}</span>
          {execution.received && <span className="text-white">Received {units(execution.received, 6)} USDC (verified)</span>}
          {execution.fee && <span className="text-white/70">Fee {units(execution.fee, 8)} HBAR</span>}
          {execution.explorerUrl && <a href={execution.explorerUrl} target="_blank" rel="noreferrer" className="text-[#AFDDFF] underline">HashScan</a>}
          {execution.message && <span className="text-white/70">{execution.message}</span>}
        </div>
      )}
      {error && <p className="font-mono-tabular text-[11px] text-[var(--axiom-warn)]">{error}</p>}
    </section>
  );
}
