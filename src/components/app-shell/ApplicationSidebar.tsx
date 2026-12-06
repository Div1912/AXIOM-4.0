"use client";

import type { KeyboardEvent } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import * as Tooltip from "@radix-ui/react-tooltip";
import {
  Activity,
  BookOpen,
  Cpu,
  ExternalLink,
  Landmark,
  LayoutGrid,
  Settings,
  ShieldCheck,
  X,
} from "lucide-react";
import { AxiomMark, GithubMark } from "@/components/icons/BrandMarks";
import {
  SIDEBAR_GROUPS,
  isNavItemActive,
  type AppNavIconId,
  type NavItemConfig,
} from "@/lib/app-navigation";
import type { TreasuryWorkspace } from "@/types/onboarding";

function renderNavIcon(icon: AppNavIconId, className: string) {
  switch (icon) {
    case "overview":
      return <LayoutGrid className={className} strokeWidth={1.75} />;
    case "intelligence":
      return <Cpu className={className} strokeWidth={1.75} />;
    case "treasury":
      return <Landmark className={className} strokeWidth={1.75} />;
    case "activity":
      return <Activity className={className} strokeWidth={1.75} />;
    case "trust":
      return <ShieldCheck className={className} strokeWidth={1.75} />;
    case "settings":
      return <Settings className={className} strokeWidth={1.75} />;
    case "docs":
      return <BookOpen className={className} strokeWidth={1.75} />;
    case "github":
      return <GithubMark className={className} />;
  }
}

interface SidebarContentProps {
  workspace: TreasuryWorkspace;
  workspaces: TreasuryWorkspace[];
  collapsed?: boolean;
  onNavigate?: () => void;
  onCloseMobile?: () => void;
}

export function SidebarContent({
  collapsed = false,
  onNavigate,
  onCloseMobile,
}: SidebarContentProps) {
  const pathname = usePathname();

  const workspaceItems =
    SIDEBAR_GROUPS.find((g) => g.id === "workspace")?.items ?? [];
  const managementItems =
    SIDEBAR_GROUPS.find((g) => g.id === "management")?.items ?? [];
  const resourceItems =
    SIDEBAR_GROUPS.find((g) => g.id === "resources")?.items ?? [];

  function handleNavKeyDown(e: KeyboardEvent<HTMLElement>) {
    if (
      e.key !== "ArrowDown" &&
      e.key !== "ArrowUp" &&
      e.key !== "Home" &&
      e.key !== "End"
    ) {
      return;
    }
    const links = Array.from(
      e.currentTarget.querySelectorAll<HTMLAnchorElement>("a[data-sidebar-link]")
    );
    if (links.length === 0) return;
    const currentIndex = links.indexOf(document.activeElement as HTMLAnchorElement);
    e.preventDefault();
    if (e.key === "Home") {
      links[0]?.focus();
      return;
    }
    if (e.key === "End") {
      links[links.length - 1]?.focus();
      return;
    }
    const delta = e.key === "ArrowDown" ? 1 : -1;
    const nextIndex =
      currentIndex === -1
        ? 0
        : (currentIndex + delta + links.length) % links.length;
    links[nextIndex]?.focus();
  }

  function renderNavLink(item: NavItemConfig, subtle = false) {
    const active = !item.external && isNavItemActive(pathname, item.href);

    const linkClass = subtle
      ? `group flex items-center rounded-[5px] font-manrope text-xs transition-colors ${
          collapsed
            ? "h-9 w-full justify-center px-0"
            : "min-h-[34px] gap-2.5 px-2.5 py-1.5"
        } text-white/55 hover:bg-white/[0.04] hover:text-white/90`
      : `group flex items-center rounded-[6px] border font-manrope text-[13px] transition-colors ${
          collapsed
            ? "h-10 w-full justify-center px-0"
            : "min-h-[40px] gap-3 px-3 py-2"
        } ${
          active
            ? "border-[#AFDDFF]/35 bg-[#AFDDFF]/10 text-white"
            : "border-transparent text-white/70 hover:bg-white/[0.04] hover:text-white"
        }`;

    const content = (
      <>
        <span
          className={`shrink-0 transition-colors ${
            active
              ? "text-[#AFDDFF]"
              : subtle
                ? "text-white/45 group-hover:text-white/80"
                : "text-white/50 group-hover:text-[#AFDDFF]"
          }`}
        >
          {renderNavIcon(item.icon, subtle ? "h-3.5 w-3.5" : "h-4 w-4")}
        </span>
        {!collapsed && (
          <span className={`flex-1 truncate ${active ? "font-medium" : "font-normal"}`}>
            {item.label}
          </span>
        )}
        {!collapsed && item.external && (
          <ExternalLink className="h-3 w-3 shrink-0 text-white/30 group-hover:text-white/65" />
        )}
      </>
    );

    const anchor = item.external ? (
      <a
        key={item.id}
        href={item.href}
        target="_blank"
        rel="noopener noreferrer"
        data-sidebar-link="true"
        onClick={onNavigate}
        aria-label={collapsed ? item.label : undefined}
        className={linkClass}
      >
        {content}
      </a>
    ) : (
      <Link
        key={item.id}
        href={item.href}
        data-sidebar-link="true"
        onClick={onNavigate}
        aria-current={active ? "page" : undefined}
        aria-label={collapsed ? item.label : undefined}
        className={linkClass}
      >
        {content}
      </Link>
    );

    if (!collapsed) return anchor;

    return (
      <Tooltip.Root key={item.id}>
        <Tooltip.Trigger asChild>{anchor}</Tooltip.Trigger>
        <Tooltip.Portal>
          <Tooltip.Content
            side="right"
            sideOffset={8}
            className="z-50 rounded-[5px] border border-white/15 bg-[#090C0F] px-2.5 py-1 font-manrope text-xs font-medium text-white shadow-xl"
          >
            {item.label}
          </Tooltip.Content>
        </Tooltip.Portal>
      </Tooltip.Root>
    );
  }

  return (
    <Tooltip.Provider delayDuration={150}>
      <div className="flex h-full flex-col bg-[#07090B]/84 backdrop-blur-xl">
        {/* Branding */}
        <div
          className={`flex h-14 shrink-0 items-center border-b border-white/10 ${
            collapsed ? "justify-center px-2" : "justify-between px-4"
          }`}
        >
          <Link
            href="/app/overview"
            onClick={onNavigate}
            className="inline-flex items-center gap-2.5 text-white transition-opacity hover:opacity-85"
            aria-label="AXIOM Overview"
          >
            <AxiomMark className="h-6 w-6 shrink-0 text-white" accent="#AFDDFF" />
            {!collapsed && (
              <span className="font-graphik text-[17px] leading-none tracking-tight text-white">
                AXIOM
              </span>
            )}
          </Link>
          {!collapsed && onCloseMobile && (
            <button
              type="button"
              onClick={onCloseMobile}
              aria-label="Close navigation menu"
              className="inline-flex h-8 w-8 items-center justify-center rounded-[5px] border border-white/12 bg-black/50 text-white/75 hover:border-[#AFDDFF]/55 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>

        {/* Primary Navigation */}
        <nav
          aria-label="Application navigation"
          onKeyDown={handleNavKeyDown}
          className="flex-1 overflow-y-auto px-3 py-4"
        >
          <div className="space-y-1">
            {workspaceItems.map((item) => renderNavLink(item))}
          </div>

          <div className="my-4 border-t border-white/8" />

          <div className="space-y-1">
            {managementItems.map((item) => renderNavLink(item))}
          </div>
        </nav>

        {/* Subtle Compact Secondary Resources Footer */}
        <div className="shrink-0 border-t border-white/8 px-3 py-3">
          {!collapsed && (
            <div className="mb-1.5 px-2.5 font-manrope text-[11px] font-medium text-white/40">
              Resources
            </div>
          )}
          <div className="space-y-0.5">
            {resourceItems.map((item) => renderNavLink(item, true))}
          </div>
        </div>
      </div>
    </Tooltip.Provider>
  );
}

export function ApplicationSidebar({
  workspace,
  workspaces,
  collapsed,
}: {
  workspace: TreasuryWorkspace;
  workspaces: TreasuryWorkspace[];
  collapsed: boolean;
}) {
  return (
    <aside
      aria-label="Primary application sidebar"
      className={`hidden shrink-0 border-r border-white/10 lg:block ${
        collapsed ? "w-[68px]" : "w-[224px]"
      }`}
    >
      <div className="sticky top-0 h-screen">
        <SidebarContent
          workspace={workspace}
          workspaces={workspaces}
          collapsed={collapsed}
        />
      </div>
    </aside>
  );
}
