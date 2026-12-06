"use client";

import { useCallback, useEffect, useState } from "react";
import {
  anchorWorkspaceAuditRecord,
  createWorkspaceHcsTopic,
  fetchWorkspaceAgentIdentity,
  fetchWorkspaceCrossChain,
  fetchWorkspaceHcsTopics,
  fetchWorkspaceProviders,
  fetchWorkspaceUniswap,
  fetchWorkspaceX402,
  quoteWorkspaceCrossChain,
  registerWorkspaceAgentIdentity,
  registerWorkspaceProvider,
  updateWorkspaceAgentIdentity,
  updateWorkspaceX402Payment,
  verifyWorkspaceAuditAnchor,
} from "@/lib/workspace-api";
import { formatIntegerTokenUnits } from "@/lib/treasury-overview";
import type {
  AgentIdentityRecord,
  AuditRecord,
  CrossChainRouteQuote,
  CrossChainTransferRecord,
  HcsTopicRecord,
  X402PaymentRecord,
} from "@/types/finance";

type Cap = { id: string; status: string; detail: string };

const statusTone = (s: string) =>
  s === "available" || s === "configured" || s === "settled" || s === "verified" || s === "active"
    ? "text-[var(--axiom-success)]"
    : s === "unsupported" || s === "unavailable" || s === "awaiting_approval" || s === "authorized"
      ? "text-[var(--axiom-warn)]"
      : "text-[#AFDDFF]";

/** Execution Workspace: Unichain Uniswap V3/V4 + Cross-Chain USDT0 LayerZero OFT -> Hedera SaucerSwap V2 status & quote. */
export function CrossChainAndUniswapPanel({
  workspaceId,
  objectiveId,
}: {
  workspaceId: string;
  objectiveId: string;
}) {
  const [uniCaps, setUniCaps] = useState<Cap[]>([]);
  const [ccCaps, setCcCaps] = useState<Cap[]>([]);
  const [transfers, setTransfers] = useState<CrossChainTransferRecord[]>([]);
  const [quote, setQuote] = useState<CrossChainRouteQuote | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [u, c] = await Promise.all([
      fetchWorkspaceUniswap(workspaceId),
      fetchWorkspaceCrossChain(workspaceId, objectiveId),
    ]);
    if ("data" in u) setUniCaps(u.data.capabilities ?? []);
    if ("data" in c) {
      setCcCaps(c.data.capabilities ?? []);
      setTransfers(c.data.transfers ?? []);
    }
  }, [workspaceId, objectiveId]);

  useEffect(() => {
    let closed = false;
    void (async () => {
      const [u, c] = await Promise.all([
        fetchWorkspaceUniswap(workspaceId),
        fetchWorkspaceCrossChain(workspaceId, objectiveId),
      ]);
      if (closed) return;
      if ("data" in u) setUniCaps(u.data.capabilities ?? []);
      if ("data" in c) {
        setCcCaps(c.data.capabilities ?? []);
        setTransfers(c.data.transfers ?? []);
      }
    })();
    return () => {
      closed = true;
    };
  }, [workspaceId, objectiveId]);

  const handleQuote = async () => {
    setBusy(true);
    setMsg(null);
    const res = await quoteWorkspaceCrossChain(workspaceId, { objectiveId });
    setBusy(false);
    if ("error" in res) {
      setMsg(res.error.message);
      return;
    }
    setQuote(res.data);
    if (!res.data.supported) setMsg(res.data.availabilityReason ?? "Cross-chain route unavailable.");
    await load();
  };

  const primaryCc = ccCaps[0];
  const primaryUni = uniCaps[0];
  const isCcUnsupported =
    primaryCc?.status?.toLowerCase().includes("unsupported") ||
    primaryCc?.status?.toLowerCase().includes("offline") ||
    primaryCc?.detail?.toLowerCase().includes("testnet");

  return (
    <section
      aria-label="Unichain Uniswap and Cross-Chain Liquidity"
      className="space-y-2.5 rounded-lg border border-white/10 bg-[#0B0E11]/80 p-4 text-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="font-medium text-white/90">Cross-Chain &amp; Unichain Liquidity</span>
          {primaryUni && (
            <span className={`font-mono-tabular text-[11px] ${statusTone(primaryUni.status)}`}>
              Uniswap: {primaryUni.status}
            </span>
          )}
          {primaryCc && (
            <>
              <span className="text-white/25">·</span>
              <span className={`font-mono-tabular text-[11px] ${statusTone(primaryCc.status)}`}>
                USDT0 OFT: {isCcUnsupported ? "Unsupported on Testnet" : primaryCc.status}
              </span>
            </>
          )}
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={() => void handleQuote()}
          className="rounded-md border border-white/15 bg-white/[0.04] px-2.5 py-1.5 text-xs font-medium text-[#AFDDFF] transition-colors duration-150 hover:border-[#AFDDFF]/50 hover:bg-white/[0.08] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#AFDDFF] disabled:opacity-50"
        >
          {busy ? "Checking route..." : "Quote USDT0 Cross-Chain Route"}
        </button>
      </div>
      {primaryCc && (
        <p className="text-xs leading-relaxed text-white/70">{primaryCc.detail}</p>
      )}
      {quote && quote.supported && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-[4px] border border-white/10 bg-black/45 px-3 py-2 font-mono-tabular text-[11px]">
          <span className="text-white">
            In: {formatIntegerTokenUnits(BigInt(quote.inputAmount), 6, 2)} USDC
          </span>
          <span className="text-[#AFDDFF]">
            Expected Hedera Out: {formatIntegerTokenUnits(BigInt(quote.expectedDestinationOut), 6, 2)} USDC
          </span>
          <span className={quote.destinationCompatibility.ready ? "text-[var(--axiom-success)]" : "text-[var(--axiom-warn)]"}>
            Destination Ready: {quote.destinationCompatibility.ready ? "YES" : "NO"} ({quote.destinationCompatibility.detail})
          </span>
        </div>
      )}
      {transfers.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 font-mono-tabular text-[11px] text-white/75">
          <span>Tracked transfers: {transfers.length}</span>
          <span>·</span>
          <span className={statusTone(transfers[0].status)}>
            Latest: {transfers[0].status}
          </span>
        </div>
      )}
      {msg && <p className="font-mono-tabular text-[11px] text-[var(--axiom-warn)]">{msg}</p>}
    </section>
  );
}

/** Trust Center: Live Ethereum L1 ENS provider verification (with Draft ENSIP-25/26/31 notice) + x402 facilitator & budget status. */
export function TrustAndX402StatusBar({ workspaceId }: { workspaceId: string }) {
  const [providerCount, setProviderCount] = useState<number | null>(null);
  const [x402Info, setX402Info] = useState<{
    facilitatorStatus: string;
    remainingBudgetUsdc: string;
    payments: X402PaymentRecord[];
  } | null>(null);
  const [ensInput, setEnsInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  const reload = useCallback(async () => {
    const [p, x] = await Promise.all([
      fetchWorkspaceProviders(workspaceId),
      fetchWorkspaceX402(workspaceId),
    ]);
    if ("data" in p) setProviderCount(p.data.providers.length);
    if ("data" in x) {
      setX402Info({
        facilitatorStatus: x.data.facilitator.status,
        remainingBudgetUsdc: x.data.budget.remainingBudgetUsdc,
        payments: x.data.payments,
      });
    }
  }, [workspaceId]);

  useEffect(() => {
    let closed = false;
    void (async () => {
      const [p, x] = await Promise.all([
        fetchWorkspaceProviders(workspaceId),
        fetchWorkspaceX402(workspaceId),
      ]);
      if (closed) return;
      if ("data" in p) setProviderCount(p.data.providers.length);
      if ("data" in x) {
        setX402Info({
          facilitatorStatus: x.data.facilitator.status,
          remainingBudgetUsdc: x.data.budget.remainingBudgetUsdc,
          payments: x.data.payments,
        });
      }
    })();
    return () => {
      closed = true;
    };
  }, [workspaceId]);

  const handleResolveEns = async () => {
    const clean = ensInput.trim();
    if (!clean) return;
    setBusy(true);
    setFeedback(null);
    const res = await registerWorkspaceProvider(workspaceId, { ensName: clean });
    setBusy(false);
    if ("error" in res) {
      setFeedback(res.error.message);
      return;
    }
    setEnsInput("");
    setFeedback(`Resolved ${clean} via Ethereum L1 ENS (Draft ENSIP-25/26/31 extensions labeled).`);
    await reload();
  };

  const handleApproveX402 = async (paymentId: string, action: "approve_and_settle" | "reject") => {
    setBusy(true);
    const res = await updateWorkspaceX402Payment(workspaceId, paymentId, { action });
    setBusy(false);
    setFeedback("error" in res ? res.error.message : `x402 payment ${action === "reject" ? "rejected" : "updated"}.`);
    await reload();
  };

  const awaiting = x402Info?.payments.find((p) => p.status === "authorized" && !p.txHash);

  return (
    <section
      aria-label="Live ENS and x402 Trust Status"
      className="space-y-2 rounded-lg border border-white/10 bg-[#0B0E11]/80 px-4 py-3 text-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="font-medium text-white/90">ENS &amp; x402 Infrastructure</span>
          <span className="font-mono-tabular text-[11px] text-[#AFDDFF]">
            Configured ENS Providers: {providerCount ?? "…"}
          </span>
          <span className="text-[11px] text-white/60">
            ENSv2 L1 · ENSIP-25/26/31 (Draft Standard)
          </span>
          {x402Info && (
            <>
              <span className="text-white/25">·</span>
              <span className={`font-mono-tabular text-[11px] ${statusTone(x402Info.facilitatorStatus)}`}>
                x402 Facilitator: {x402Info.facilitatorStatus}
              </span>
              <span className="font-mono-tabular text-[11px] text-white/80">
                Intel Budget Left: {formatIntegerTokenUnits(BigInt(x402Info.remainingBudgetUsdc), 6, 2)} USDC
              </span>
            </>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          <input
            type="text"
            value={ensInput}
            onChange={(e) => setEnsInput(e.target.value)}
            placeholder="vitalik.eth"
            aria-label="Resolve ENS provider on Ethereum L1"
            className="w-36 rounded-[4px] border border-white/15 bg-black/60 px-2 py-1 font-mono-tabular text-[11px] text-white placeholder:text-white/35"
          />
          <button
            type="button"
            disabled={busy || !ensInput.trim()}
            onClick={() => void handleResolveEns()}
            className="rounded-[4px] border border-white/15 bg-black/60 px-2.5 py-1 font-mono-tabular text-[11px] text-[#AFDDFF] hover:border-[#AFDDFF]/50 disabled:opacity-50"
          >
            Resolve L1 ENS
          </button>
        </div>
      </div>
      {awaiting && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-[4px] border border-[var(--axiom-warn)]/35 bg-black/50 px-3 py-1.5 font-mono-tabular text-[11px]">
          <span className="text-[var(--axiom-warn)]">
            x402 Challenge Awaiting Explicit Approval: {formatIntegerTokenUnits(BigInt(awaiting.amount), 6, 4)} USDC ({awaiting.network})
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleApproveX402(awaiting.id, "reject")}
              className="rounded-[3px] border border-white/15 px-2 py-0.5 text-white/75 hover:text-white"
            >
              Reject
            </button>
          </div>
        </div>
      )}
      {feedback && <p className="font-mono-tabular text-[11px] text-[#AFDDFF]">{feedback}</p>}
    </section>
  );
}

/** Activity & Audit: Live Hedera Consensus Service topic status, decision commitment anchoring, and Mirror Node verification. */
export function HcsAuditAnchorBar({
  workspaceId,
  auditRecords,
}: {
  workspaceId: string;
  auditRecords?: AuditRecord[];
}) {
  const [topics, setTopics] = useState<HcsTopicRecord[]>([]);
  const [caps, setCaps] = useState<Cap[]>([]);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const reload = useCallback(async () => {
    const res = await fetchWorkspaceHcsTopics(workspaceId);
    if ("data" in res) {
      setTopics(res.data.topics ?? []);
      setCaps(res.data.capabilities ?? []);
    }
  }, [workspaceId]);

  useEffect(() => {
    let closed = false;
    void (async () => {
      const res = await fetchWorkspaceHcsTopics(workspaceId);
      if (closed || !("data" in res)) return;
      setTopics(res.data.topics ?? []);
      setCaps(res.data.capabilities ?? []);
    })();
    return () => {
      closed = true;
    };
  }, [workspaceId]);

  const unanchored = auditRecords?.find((r) => !r.hcsSequenceNumber);
  const anchored = auditRecords?.find((r) => Boolean(r.hcsSequenceNumber));

  const handleCreateTopic = async () => {
    setBusy(true);
    setNote(null);
    const res = await createWorkspaceHcsTopic(workspaceId, "AXIOM 4.0 Decision Audit");
    setBusy(false);
    setNote("error" in res ? res.error.message : `Created HCS topic ${res.data.topicId}.`);
    await reload();
  };

  const handleAnchorLatest = async () => {
    if (!unanchored) return;
    setBusy(true);
    setNote(null);
    const res = await anchorWorkspaceAuditRecord(workspaceId, unanchored.id);
    setBusy(false);
    setNote(
      "error" in res
        ? res.error.message
        : `Anchored commitment to ${res.data.topicId} seq #${res.data.sequenceNumber}.`
    );
  };

  const handleVerifyLatest = async () => {
    if (!anchored) return;
    setBusy(true);
    setNote(null);
    const res = await verifyWorkspaceAuditAnchor(workspaceId, anchored.id);
    setBusy(false);
    setNote(
      "error" in res
        ? res.error.message
        : `Mirror Node check: ${String(res.data.status ?? "checked")} (${String(res.data.reason ?? "")})`
    );
  };

  const primaryCap = caps[0];

  return (
    <section
      aria-label="HCS Decision Audit Infrastructure"
      className="space-y-1.5 rounded-[6px] border border-white/12 bg-[#0B0E11]/78 px-4 py-3 text-xs backdrop-blur-md"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 font-mono-tabular text-[11px]">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="text-[var(--axiom-ink-secondary)]">HCS AUDIT ANCHORING</span>
          {primaryCap && (
            <span className={statusTone(primaryCap.status)}>
              {primaryCap.status.toUpperCase()} · {primaryCap.detail}
            </span>
          )}
          {topics[0] && (
            <span className="text-[#AFDDFF]">Active Topic: {topics[0].topicId}</span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {topics.length === 0 && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleCreateTopic()}
              className="rounded-[4px] border border-white/15 bg-black/60 px-2.5 py-1 text-[11px] text-white/80 hover:text-white disabled:opacity-50"
            >
              Create HCS Topic
            </button>
          )}
          {unanchored && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleAnchorLatest()}
              className="rounded-[4px] border border-white/15 bg-black/60 px-2.5 py-1 text-[11px] text-[#AFDDFF] hover:border-[#AFDDFF]/50 disabled:opacity-50"
            >
              Anchor Latest Record
            </button>
          )}
          {anchored && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleVerifyLatest()}
              className="rounded-[4px] border border-white/15 bg-black/60 px-2.5 py-1 text-[11px] text-[var(--axiom-success)] disabled:opacity-50"
            >
              Verify Mirror Hash
            </button>
          )}
        </div>
      </div>
      {note && <p className="font-mono-tabular text-[11px] text-[var(--axiom-warn)]">{note}</p>}
    </section>
  );
}

/** Settings: HCS-14 Agent Identity UAID/DID + Draft EIP-8004 live registry read + explicit spending-authority separation. */
export function AgentIdentityControlPanel({ workspaceId }: { workspaceId: string }) {
  const [identities, setIdentities] = useState<AgentIdentityRecord[]>([]);
  const [ercSummary, setErcSummary] = useState<string | null>(null);
  const [pubCommitment, setPubCommitment] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const reload = useCallback(async () => {
    const res = await fetchWorkspaceAgentIdentity(workspaceId);
    if ("data" in res) {
      setIdentities(res.data.identities ?? []);
      const erc = res.data.erc8004 as { erc8004Status?: string; identityRegistryName?: string | null; network?: string } | undefined;
      if (erc) {
        setErcSummary(
          `${erc.network ?? "evm"} · ${erc.identityRegistryName ?? "IdentityRegistry"} (${erc.erc8004Status ?? "draft_erc8004"})`
        );
      }
    }
  }, [workspaceId]);

  useEffect(() => {
    let closed = false;
    void (async () => {
      const res = await fetchWorkspaceAgentIdentity(workspaceId);
      if (closed || !("data" in res)) return;
      setIdentities(res.data.identities ?? []);
      const erc = res.data.erc8004 as { erc8004Status?: string; identityRegistryName?: string | null; network?: string } | undefined;
      if (erc) {
        setErcSummary(
          `${erc.network ?? "evm"} · ${erc.identityRegistryName ?? "IdentityRegistry"} (${erc.erc8004Status ?? "draft_erc8004"})`
        );
      }
    })();
    return () => {
      closed = true;
    };
  }, [workspaceId]);

  const active = identities.find((i) => i.status === "active");

  const handleRegister = async () => {
    const clean = pubCommitment.trim();
    if (!clean) return;
    setBusy(true);
    setMsg(null);
    const res = await registerWorkspaceAgentIdentity(workspaceId, {
      publicKeyCommitment: clean,
      profileLabel: "AXIOM Treasury Intelligence Agent",
    });
    setBusy(false);
    if ("error" in res) {
      setMsg(res.error.message);
      return;
    }
    setPubCommitment("");
    setMsg(`Registered HCS-14 UAID ${res.data.hcs14Uaid}.`);
    await reload();
  };

  const handleRevoke = async (identityId: string) => {
    setBusy(true);
    setMsg(null);
    const res = await updateWorkspaceAgentIdentity(workspaceId, {
      identityId,
      action: "revoke",
      reason: "Operator revoked identity via Settings.",
    });
    setBusy(false);
    setMsg("error" in res ? res.error.message : "Agent identity revoked.");
    await reload();
  };

  return (
    <section
      aria-label="Agent Identity and Capability Verification"
      className="space-y-2 rounded-[6px] border border-white/12 bg-[#0B0E11]/78 p-4 text-xs backdrop-blur-md"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-display text-sm font-semibold text-white">
            Agent Identity &amp; Capability Verification (HCS-14 · Draft EIP-8004)
          </h2>
          <p className="text-[11px] text-[var(--axiom-ink-secondary)]">
            Proves agent provenance and verified module capabilities only; never grants treasury fund-spending authority.
          </p>
        </div>
        {ercSummary && (
          <span className="rounded-[4px] border border-white/12 bg-black/50 px-2.5 py-1 font-mono-tabular text-[10px] text-[#AFDDFF]">
            ERC-8004: {ercSummary}
          </span>
        )}
      </div>

      {active ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-[4px] border border-white/10 bg-black/45 px-3 py-2 font-mono-tabular text-[11px]">
          <div className="space-y-0.5">
            <div className="text-white">UAID: {active.hcs14Uaid}</div>
            <div className="text-white/60">
              Manifest SHA-256: {active.manifestHash.slice(0, 18)}… · Spending Authority: NONE
            </div>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleRevoke(active.id)}
            className="rounded-[4px] border border-[var(--axiom-danger)]/45 bg-[var(--axiom-danger-dim)] px-2.5 py-1 text-[11px] text-[var(--axiom-danger)] disabled:opacity-50"
          >
            Revoke Identity
          </button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={pubCommitment}
            onChange={(e) => setPubCommitment(e.target.value)}
            placeholder="0x... public key address or commitment fingerprint (never a private key)"
            aria-label="Agent public key commitment"
            className="min-w-[260px] flex-1 rounded-[4px] border border-white/15 bg-black/60 px-2.5 py-1.5 font-mono-tabular text-[11px] text-white placeholder:text-white/35"
          />
          <button
            type="button"
            disabled={busy || !pubCommitment.trim()}
            onClick={() => void handleRegister()}
            className="rounded-[4px] border border-white/15 bg-black/60 px-3 py-1.5 font-mono-tabular text-[11px] text-[#AFDDFF] hover:border-[#AFDDFF]/50 disabled:opacity-50"
          >
            Register HCS-14 Identity
          </button>
        </div>
      )}
      {msg && <p className="font-mono-tabular text-[11px] text-[var(--axiom-warn)]">{msg}</p>}
    </section>
  );
}
