"use client";

import { useEffect, useRef, useState } from "react";

type FormulaItem = {
  label: string;
  formula: string;
  note?: string;
};

type Props = {
  title?: string;
  items: FormulaItem[];
  inline?: boolean;
  placement?: "top" | "bottom";
};

export function FormulaFooter({
  title = "计算口径与公式",
  items,
  inline = false,
  placement = "top",
}: Props) {
  const [hovered, setHovered] = useState(false);
  const [pinned, setPinned] = useState(false);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const isOpen = hovered || pinned;

  const cancelClose = () => {
    if (closeTimerRef.current !== null) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  };

  const handleMouseEnter = () => {
    cancelClose();
    setHovered(true);
  };

  const handleMouseLeave = () => {
    cancelClose();
    closeTimerRef.current = setTimeout(() => {
      setHovered(false);
    }, 120);
  };

  useEffect(() => {
    return () => cancelClose();
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) {
        setPinned(false);
        setHovered(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setPinned(false);
        setHovered(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [isOpen]);

  if (!items.length) return null;

  const trigger = (
    <div
      ref={wrapperRef}
      className={inline ? "relative inline-flex shrink-0" : "relative inline-flex"}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      onFocus={handleMouseEnter}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setPinned(false);
          setHovered(false);
        }
      }}
    >
      <button
        type="button"
        aria-label={title}
        aria-expanded={isOpen}
        aria-haspopup="dialog"
        title={title}
        onClick={() => setPinned((prev) => !prev)}
        className={`inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-full border text-xs font-bold transition ${
          isOpen
            ? "border-[var(--gold-bright)] bg-[rgba(212,175,106,0.32)] text-[var(--gold-bright)] shadow-[0_0_14px_rgba(240,215,140,0.4)] ring-1 ring-[rgba(240,215,140,0.35)]"
            : "border-[rgba(240,215,140,0.65)] bg-[rgba(212,175,106,0.16)] text-[var(--gold-bright)] shadow-[0_0_10px_rgba(212,175,106,0.22)] hover:border-[var(--gold-bright)] hover:bg-[rgba(212,175,106,0.28)] hover:shadow-[0_0_14px_rgba(240,215,140,0.38)]"
        }`}
      >
        ?
      </button>

      {isOpen && (
        <div
          role="dialog"
          aria-label={title}
          className={`absolute right-0 z-40 max-h-[70vh] w-[min(calc(100vw-2rem),28rem)] overflow-y-auto rounded-2xl border border-[rgba(212,175,106,0.3)] bg-[#101829]/95 p-3.5 text-left text-[11px] leading-relaxed text-[var(--muted)] shadow-2xl backdrop-blur-md ${
            placement === "bottom" ? "top-full mt-2" : "bottom-full mb-2"
          }`}
        >
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-[var(--gold-bright)]">{title}</span>
            {pinned && (
              <button
                type="button"
                onClick={() => {
                  setPinned(false);
                  setHovered(false);
                }}
                className="cursor-pointer text-[11px] text-[var(--muted)] hover:text-[var(--text)]"
                aria-label="关闭说明"
              >
                ✕
              </button>
            )}
          </div>
          <ul className="divide-y divide-white/10">
            {items.map((item) => (
              <li key={item.label} className="py-2 first:pt-0 last:pb-0">
                <div className="font-medium text-[var(--text)]">{item.label}</div>
                <code className="mt-1 block break-words rounded-lg bg-white/[0.05] px-2 py-1 font-mono text-[10.5px] text-[var(--gold-bright)]">
                  {item.formula}
                </code>
                {item.note && (
                  <div className="mt-1 text-[10.5px] text-[var(--muted)]">{item.note}</div>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );

  if (inline) return trigger;

  return <footer className="mt-2 flex justify-end">{trigger}</footer>;
}
