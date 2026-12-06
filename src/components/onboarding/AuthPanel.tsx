"use client";

import { useState } from "react";
import { Loader2, LogOut, Mail, RefreshCw, Wallet } from "lucide-react";
import { useWallets } from "@/components/providers/WalletProvider";

const BUTTON =
  "inline-flex min-h-[32px] items-center gap-1.5 rounded-[3px] border border-white/15 bg-black/60 px-2.5 font-manrope text-[11px] text-white hover:border-[#AFDDFF]/60 hover:text-[#AFDDFF] disabled:opacity-50";

/** Sign-in status and actions: EVM wallet (SIWE) or email link. Authentication never requests keys or transactions. */
export function AuthPanel({ onConnectEvm }: { onConnectEvm?: () => void }) {
  const { auth, wallets } = useWallets();
  const [email, setEmail] = useState("");
  const busy = auth.status === "loading" || auth.status === "authenticating";
  const user = auth.session?.user;

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-[4px] border border-white/10 bg-black/45 px-3.5 py-2.5 text-xs">
      <span className="inline-flex items-center gap-2 text-[var(--axiom-ink-secondary)]" role="status">
        {busy && <Loader2 className="h-3.5 w-3.5 animate-spin text-[#AFDDFF]" />}
        {user
          ? `Signed in${user.email ? ` as ${user.email}` : " with wallet"}.`
          : busy
            ? "Authenticating..."
            : (auth.message ?? "Sign in to continue.")}
      </span>

      {user ? (
        <button type="button" onClick={() => void auth.signOut()} className={BUTTON}>
          <LogOut className="h-3 w-3" />
          Sign out
        </button>
      ) : auth.status === "unavailable" ? (
        <button type="button" disabled={busy} onClick={() => void auth.refresh()} className={BUTTON}>
          <RefreshCw className="h-3 w-3" />
          Retry
        </button>
      ) : (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void auth.signInWithEmail(email.trim());
          }}
        >
          <button
            type="button"
            disabled={busy}
            onClick={() => (wallets.evm.connected ? void auth.signInWithEvm() : onConnectEvm?.())}
            className={BUTTON}
          >
            <Wallet className="h-3 w-3" />
            {wallets.evm.connected ? "Sign in with EVM wallet" : "Connect EVM wallet"}
          </button>
          <input
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@company.com"
            aria-label="Email address"
            className="min-h-[32px] w-44 rounded-[3px] border border-white/15 bg-black/60 px-2.5 font-manrope text-[11px] text-white placeholder:text-white/40 focus:border-[#AFDDFF]/60 focus:outline-none"
          />
          <button type="submit" disabled={busy} className={BUTTON}>
            <Mail className="h-3 w-3" />
            Email link
          </button>
        </form>
      )}
    </div>
  );
}
