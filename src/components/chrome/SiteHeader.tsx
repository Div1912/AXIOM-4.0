"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { motion, useReducedMotion } from "motion/react";
import { Menu, X, Wallet } from "lucide-react";
import { GithubMark } from "@/components/icons/BrandMarks";
import {
  MorphingNavbar,
  useNavbarScrollState,
} from "@/components/chrome/MorphingNavbar";

const NAV_LINKS = [
  { number: "01", label: "PRODUCT", href: "/#product", delay: "350ms" },
  {
    number: "02",
    label: "INTELLIGENCE",
    href: "/#intelligence-action",
    delay: "450ms",
  },
  { number: "03", label: "ECOSYSTEM", href: "/#ecosystem", delay: "550ms" },
  { number: "04", label: "SECURITY", href: "/#security", delay: "650ms" },
  { number: "05", label: "DOCS", href: "/docs", delay: "750ms" },
];

function NavItem({
  number,
  label,
  href,
  delay,
  compact,
}: {
  number: string;
  label: string;
  href: string;
  delay: string;
  compact: boolean;
}) {
  return (
    <Link
      href={href}
      className="flex items-center gap-[3px] whitespace-nowrap anim-fade-up"
      style={{ animationDelay: delay }}
    >
      <span
        className={`font-manrope text-[#AFDDFF]/80 leading-[15.6px] transition-[font-size] duration-200 ${
          compact ? "text-[11px] xl:text-[12px]" : "text-[13px]"
        }`}
      >
        {number}.
      </span>
      <span
        className={`font-manrope text-white leading-[15.6px] cursor-pointer hover:text-[#AFDDFF] transition-colors ${
          compact ? "text-[11px] xl:text-[12px]" : "text-[13px]"
        }`}
      >
        {label}
      </span>
    </Link>
  );
}

export function SiteHeader() {
  const [menuOpen, setMenuOpen] = useState(false);
  const scrolled = useNavbarScrollState();
  const reduced = Boolean(useReducedMotion());
  const pathname = usePathname();
  const isHome = pathname === "/";

  useEffect(() => {
    if (!menuOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [menuOpen]);

  return (
    <>
      <MorphingNavbar
        isScrolled={scrolled}
        variant="site"
        positioning={isHome ? "fixed" : "sticky"}
        transparentAtTop={isHome}
        zIndexClass="z-40"
      >
        <nav aria-label="Primary navigation" className="w-full flex items-center">
          {/* Left Group */}
          <div
            className={`flex items-center transition-[gap] duration-300 ${
              scrolled
                ? "gap-[14px] xl:gap-[22px]"
                : "gap-[24px] xl:gap-[40px]"
            }`}
          >
            <Link
              href="/#top"
              className={`font-graphik text-white whitespace-nowrap anim-fade-up transition-[font-size] duration-300 ${
                scrolled
                  ? "text-[16px] md:text-[17px] leading-[18px]"
                  : "text-[18px] md:text-[21px] leading-[21px]"
              }`}
              style={{ animationDelay: "200ms" }}
            >
              AXIOM
            </Link>

            <div
              className={`hidden lg:flex items-center transition-[gap] duration-300 ${
                scrolled
                  ? "gap-[12px] xl:gap-[18px]"
                  : "gap-[20px] xl:gap-[36px]"
              }`}
            >
              {NAV_LINKS.map((item) => (
                <NavItem
                  key={item.number}
                  number={item.number}
                  label={item.label}
                  href={item.href}
                  delay={item.delay}
                  compact={scrolled}
                />
              ))}
            </div>
          </div>

          {/* Right Group */}
          <div
            className="hidden lg:flex items-center ml-auto pl-3 anim-slide-right"
            style={{ animationDelay: "600ms" }}
          >
            <Wallet
              className={`text-white shrink-0 transition-[width,height] duration-300 ${
                scrolled ? "w-[14px] h-[14px]" : "w-[15px] h-[15px]"
              }`}
              strokeWidth={1.5}
              aria-hidden="true"
            />
            <motion.span
              initial={false}
              animate={{
                width: scrolled ? 0 : "auto",
                opacity: scrolled ? 0 : 1,
                marginLeft: scrolled ? 0 : 10,
              }}
              transition={reduced ? { duration: 0.01 } : { duration: 0.22 }}
              className="hidden xl:inline-block overflow-hidden font-manrope text-white text-[13px] leading-[15.6px] whitespace-nowrap"
            >
              HEDERA // UNICHAIN
            </motion.span>
            <span
              className={`font-manrope text-[#AFDDFF] leading-[15.6px] whitespace-nowrap transition-all duration-300 ${
                scrolled
                  ? "ml-[8px] text-[11px] xl:text-[12px]"
                  : "ml-[10px] text-[13px]"
              }`}
            >
              [ ACTIVE ]
            </span>
            <motion.span
              initial={false}
              animate={{
                width: scrolled ? 0 : "auto",
                opacity: scrolled ? 0 : 1,
                marginLeft: scrolled ? 0 : 18,
              }}
              transition={reduced ? { duration: 0.01 } : { duration: 0.22 }}
              className="hidden xl:inline-block overflow-hidden font-manrope text-white text-[13px] leading-[15.6px] whitespace-nowrap"
            >
              STATUS:
            </motion.span>
            <Link
              href="/app/onboarding"
              className={`font-manrope bg-[#AFDDFF] hover:bg-[#c8e8ff] text-black whitespace-nowrap transition-all ${
                scrolled
                  ? "ml-[8px] rounded-full px-[10px] py-[4px] text-[11px] xl:text-[12px] leading-[14px] font-medium"
                  : "ml-[10px] rounded-[3px] px-[5px] py-[2px] text-[13px] leading-[15.6px]"
              }`}
            >
              AXIOM_ENGINE
            </Link>
            <a
              href="https://github.com/Div1912/AXIOM-4.0"
              target="_blank"
              rel="noopener noreferrer"
              aria-label="AXIOM on GitHub"
              title="AXIOM Repository"
              className="ml-[8px] xl:ml-[10px] inline-flex items-center justify-center text-white/80 hover:text-[#AFDDFF] transition-colors shrink-0"
            >
              <GithubMark
                className={`transition-[width,height] duration-300 ${
                  scrolled ? "w-[14px] h-[14px]" : "w-[15px] h-[15px]"
                }`}
              />
            </a>
          </div>

          {/* Mobile Quick Action + Hamburger */}
          <div className="lg:hidden ml-auto flex items-center gap-2">
            <Link
              href="/app/onboarding"
              className={`font-manrope bg-[#AFDDFF] hover:bg-[#c8e8ff] text-black whitespace-nowrap transition-all ${
                scrolled
                  ? "rounded-full px-2.5 py-1 text-[11px] font-medium"
                  : "rounded-[3px] px-2 py-1 text-[11px] font-medium"
              }`}
            >
              AXIOM_ENGINE
            </Link>
            <button
              type="button"
              onClick={() => setMenuOpen((prev) => !prev)}
              aria-label="Toggle menu"
              aria-expanded={menuOpen}
              className={`relative flex items-center justify-center text-white transition-[width,height] duration-300 ${
                scrolled ? "w-[36px] h-[36px]" : "w-[40px] h-[40px]"
              }`}
            >
              <span
                className={`absolute transition-[opacity,transform] duration-300 ease-[cubic-bezier(0.76,0,0.24,1)] ${
                  menuOpen
                    ? "opacity-0 rotate-90 scale-50"
                    : "opacity-100 rotate-0 scale-100"
                }`}
              >
                <Menu className="w-[20px] h-[20px] text-white" strokeWidth={1.5} />
              </span>
              <span
                className={`absolute transition-[opacity,transform] duration-300 ease-[cubic-bezier(0.76,0,0.24,1)] ${
                  menuOpen
                    ? "opacity-100 rotate-0 scale-100"
                    : "opacity-0 -rotate-90 scale-50"
                }`}
              >
                <X className="w-[20px] h-[20px] text-white" strokeWidth={1.5} />
              </span>
            </button>
          </div>
        </nav>
      </MorphingNavbar>

      {/* Mobile Menu Overlay */}
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Mobile navigation menu"
        className={`fixed inset-0 z-50 lg:hidden transition-[visibility] duration-500 ease-[cubic-bezier(0.76,0,0.24,1)] ${
          menuOpen ? "visible pointer-events-auto" : "invisible pointer-events-none"
        }`}
      >
        <div
          onClick={() => setMenuOpen(false)}
          className={`absolute inset-0 bg-black/90 backdrop-blur-md transition-opacity duration-500 ease-[cubic-bezier(0.76,0,0.24,1)] ${
            menuOpen ? "opacity-100" : "opacity-0"
          }`}
        />

        <div
          className={`relative h-full flex flex-col px-5 pt-24 pb-10 transition-[opacity,transform] duration-500 ease-[cubic-bezier(0.76,0,0.24,1)] ${
            menuOpen ? "opacity-100 translate-y-0" : "opacity-0 -translate-y-4"
          }`}
        >
          <button
            type="button"
            onClick={() => setMenuOpen(false)}
            aria-label="Close menu"
            className="absolute top-5 right-5 w-[40px] h-[40px] flex items-center justify-center"
          >
            <X className="w-[22px] h-[22px] text-white" strokeWidth={1.5} />
          </button>

          <nav aria-label="Mobile links" className="flex flex-col gap-8">
            {NAV_LINKS.map((item, i) => (
              <Link
                key={item.number}
                href={item.href}
                onClick={() => setMenuOpen(false)}
                style={{ transitionDelay: menuOpen ? `${150 + i * 75}ms` : "0ms" }}
                className={`flex items-center gap-3 transition-[opacity,transform] duration-500 ease-[cubic-bezier(0.76,0,0.24,1)] ${
                  menuOpen
                    ? "opacity-100 translate-x-0"
                    : "opacity-0 -translate-x-6"
                }`}
              >
                <span className="font-manrope text-[#AFDDFF]/80 text-[14px] leading-[1]">
                  {item.number}.
                </span>
                <span className="font-manrope text-white text-[28px] leading-[1.2] tracking-tight hover:text-[#AFDDFF] transition-colors">
                  {item.label}
                </span>
              </Link>
            ))}
          </nav>

          <div
            style={{ transitionDelay: menuOpen ? "450ms" : "0ms" }}
            className={`mt-auto pt-10 border-t border-white/10 transition-[opacity,transform] duration-500 ease-[cubic-bezier(0.76,0,0.24,1)] ${
              menuOpen ? "opacity-100 translate-y-0" : "opacity-0 translate-y-4"
            }`}
          >
            <div className="flex items-center gap-[10px] mb-3">
              <Wallet
                className="w-[15px] h-[15px] text-white"
                strokeWidth={1.5}
                aria-hidden="true"
              />
              <span className="font-manrope text-white text-[13px] leading-[15.6px]">
                HEDERA // UNICHAIN
              </span>
              <span className="font-manrope text-[#AFDDFF] text-[13px] leading-[15.6px]">
                [ ACTIVE ]
              </span>
            </div>
            <div className="flex items-center justify-between gap-4">
              <div className="flex items-center gap-[8px]">
                <span className="font-manrope text-white text-[13px] leading-[15.6px]">
                  STATUS:
                </span>
                <Link
                  href="/app/onboarding"
                  onClick={() => setMenuOpen(false)}
                  className="font-manrope bg-[#AFDDFF] rounded-[3px] px-[5px] py-[2px] text-black text-[13px] leading-[15.6px]"
                >
                  AXIOM_ENGINE
                </Link>
              </div>
              <a
                href="https://github.com/Div1912/AXIOM-4.0"
                target="_blank"
                rel="noopener noreferrer"
                aria-label="AXIOM on GitHub"
                className="inline-flex items-center gap-1.5 font-manrope text-white/80 text-[13px] hover:text-[#AFDDFF]"
              >
                <GithubMark className="w-[15px] h-[15px]" />
                GITHUB
              </a>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
