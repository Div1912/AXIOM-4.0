"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";

interface ShellPopoverProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  trigger: (props: {
    id: string;
    "aria-expanded": boolean;
    "aria-controls": string;
    "aria-haspopup": "dialog";
    onClick: () => void;
  }) => ReactNode;
  children: ReactNode;
  align?: "left" | "right";
  widthClass?: string;
  label: string;
}

export function ShellPopover({
  open,
  onOpenChange,
  trigger,
  children,
  align = "right",
  widthClass = "w-72",
  label,
}: ShellPopoverProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const id = useId();
  const triggerId = `${id}-trigger`;
  const panelId = `${id}-panel`;

  useEffect(() => {
    if (!open) return;

    function handlePointerDown(event: PointerEvent) {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        onOpenChange(false);
      }
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        onOpenChange(false);
        const btn = document.getElementById(triggerId);
        btn?.focus();
      }
    }

    window.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [onOpenChange, open, triggerId]);

  return (
    <div ref={containerRef} className="relative">
      {trigger({
        id: triggerId,
        "aria-expanded": open,
        "aria-controls": panelId,
        "aria-haspopup": "dialog",
        onClick: () => onOpenChange(!open),
      })}

      {open && (
        <div
          id={panelId}
          role="dialog"
          aria-label={label}
          className={`absolute top-full z-50 mt-2 rounded-[6px] border border-white/15 bg-[#090C0F]/95 p-3 text-white shadow-2xl backdrop-blur-xl ${widthClass} ${
            align === "left" ? "left-0" : "right-0"
          }`}
        >
          {children}
        </div>
      )}
    </div>
  );
}
