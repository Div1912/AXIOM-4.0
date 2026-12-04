"use client";

import { useState } from "react";
import Link from "next/link";
import * as Dialog from "@radix-ui/react-dialog";
import { Menu, X, ArrowUpRight } from "lucide-react";
import { AxiomMark, GithubMark } from "@/components/icons/BrandMarks";

const NAV_ITEMS = [
  { label: "Product", href: "/#product" },
  { label: "Intelligence", href: "/#intelligence-action" },
  { label: "Ecosystem", href: "/#ecosystem" },
  { label: "Security", href: "/#security" },
  { label: "Documentation", href: "/docs" },
];

export function SiteHeader() {
  const [mobileOpen, setMobileOpen] = useState(false);

  return (
    <header className="sticky top-0 z-40 h-16 w-full border-b border-[var(--axiom-border)] bg-[#0D0F10]/95 backdrop-blur-md">
        <div className="axiom-container flex h-full items-center justify-between gap-4">
          <Link
            href="/#top"
            className="inline-flex shrink-0 items-center gap-2.5 text-[var(--axiom-ink)] transition-opacity hover:opacity-85"
            aria-label="AXIOM home"
          >
            <AxiomMark className="h-7 w-7" />
            <span className="font-display text-lg font-bold tracking-[-0.02em]">
              AXIOM
            </span>
          </Link>

          <nav
            aria-label="Primary navigation"
            className="hidden items-center gap-7 lg:flex"
          >
            {NAV_ITEMS.map((item) => (
              <Link
                key={item.label}
                href={item.href}
                className="whitespace-nowrap text-sm font-medium text-[var(--axiom-ink-secondary)] transition-colors hover:text-[var(--axiom-ink)]"
              >
                {item.label}
              </Link>
            ))}
          </nav>

          <div className="flex items-center gap-2.5">
            <a
              href="https://github.com/Div1912/AXIOM-4.0"
              target="_blank"
              rel="noopener noreferrer"
              aria-label="AXIOM on GitHub"
              title="GitHub Repository"
              className="inline-flex h-10 w-10 items-center justify-center rounded border border-[var(--axiom-border)] bg-[var(--axiom-surface)] text-[var(--axiom-ink-secondary)] transition-colors hover:border-[var(--axiom-border-strong)] hover:text-[var(--axiom-ink)] active:scale-[0.98]"
            >
              <GithubMark className="h-4 w-4" />
            </a>

            <Link
              href="/app"
              className="hidden min-h-[40px] items-center gap-1.5 rounded bg-[var(--axiom-accent)] px-4 text-sm font-semibold text-[var(--axiom-accent-ink)] transition-opacity hover:opacity-90 active:scale-[0.98] sm:inline-flex"
            >
              Launch App
              <ArrowUpRight className="h-4 w-4" />
            </Link>

            <Dialog.Root open={mobileOpen} onOpenChange={setMobileOpen}>
              <Dialog.Trigger asChild>
                <button
                  type="button"
                  aria-label="Open navigation menu"
                  aria-expanded={mobileOpen}
                  className="inline-flex h-11 w-11 items-center justify-center rounded border border-[var(--axiom-border)] bg-[var(--axiom-surface)] text-[var(--axiom-ink)] transition-colors hover:border-[var(--axiom-border-strong)] lg:hidden"
                >
                  <Menu className="h-5 w-5" />
                </button>
              </Dialog.Trigger>

              <Dialog.Portal>
                <Dialog.Overlay className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm lg:hidden" />
                <Dialog.Content className="fixed inset-y-0 right-0 z-50 flex w-[min(86vw,22rem)] flex-col border-l border-[var(--axiom-border)] bg-[var(--axiom-bg)] p-6 text-[var(--axiom-ink)] shadow-2xl lg:hidden">
                  <div className="flex items-center justify-between border-b border-[var(--axiom-border)] pb-4">
                    <Dialog.Title className="flex items-center gap-2 font-display text-base font-bold">
                      <AxiomMark className="h-6 w-6" />
                      AXIOM
                    </Dialog.Title>
                    <Dialog.Close asChild>
                      <button
                        type="button"
                        aria-label="Close navigation menu"
                        className="inline-flex h-11 w-11 items-center justify-center rounded border border-[var(--axiom-border)] bg-[var(--axiom-surface)] text-[var(--axiom-ink-secondary)] hover:text-[var(--axiom-ink)]"
                      >
                        <X className="h-5 w-5" />
                      </button>
                    </Dialog.Close>
                  </div>

                  <nav
                    aria-label="Mobile navigation"
                    className="mt-6 flex flex-1 flex-col gap-1"
                  >
                    {NAV_ITEMS.map((item) => (
                      <Link
                        key={item.label}
                        href={item.href}
                        onClick={() => setMobileOpen(false)}
                        className="flex min-h-[48px] items-center justify-between border-b border-[var(--axiom-border)]/60 px-1 text-base font-medium text-[var(--axiom-ink)] transition-colors hover:text-[var(--axiom-accent)]"
                      >
                        <span>{item.label}</span>
                        <ArrowUpRight className="h-4 w-4 text-[var(--axiom-ink-secondary)]" />
                      </Link>
                    ))}
                  </nav>

                  <div className="mt-6 space-y-3 border-t border-[var(--axiom-border)] pt-5">
                    <a
                      href="https://github.com/Div1912/AXIOM-4.0"
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => setMobileOpen(false)}
                      className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded border border-[var(--axiom-border)] bg-[var(--axiom-surface)] px-4 text-sm font-medium text-[var(--axiom-ink)]"
                    >
                      <GithubMark className="h-4 w-4" />
                      GitHub Repository
                    </a>
                    <Link
                      href="/app"
                      onClick={() => setMobileOpen(false)}
                      className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded bg-[var(--axiom-accent)] px-4 text-sm font-semibold text-[var(--axiom-accent-ink)]"
                    >
                      Launch App
                      <ArrowUpRight className="h-4 w-4" />
                    </Link>
                  </div>
                </Dialog.Content>
              </Dialog.Portal>
            </Dialog.Root>
          </div>
        </div>
      </header>
  );
}
