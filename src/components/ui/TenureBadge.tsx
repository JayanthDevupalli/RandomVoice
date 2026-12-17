"use client";

import React, { useState, useRef, useEffect, useLayoutEffect, useId, useCallback } from "react";
import { createPortal } from "react-dom";
import { getAccountTenureBadge } from "@/lib/tenure-badge";

interface TenureBadgeProps {
  accountCreatedAt?: number | string | null;
  isGuest?: boolean;
  variant?: "compact" | "full" | "icon" | "emoji-pill";
  size?: "xs" | "sm";
  className?: string;
}

const POPOVER_OPEN_EVENT = "yapclub_tenure_popover_open";
const FALLBACK_POPOVER_WIDTH = 160;
const VIEWPORT_PADDING = 8;
const EMOJI_FONT_STYLE: React.CSSProperties = {
  fontFamily: '"Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif',
};

/**
 * Renders the Wild Pack animal recognition badge based on user account age.
 */
export function TenureBadge({
  accountCreatedAt,
  isGuest = false,
  variant = "compact",
  size = "xs",
  className = "",
}: TenureBadgeProps) {
  const badge = getAccountTenureBadge(accountCreatedAt, { isGuest });
  const instanceId = useId();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const [isOpen, setIsOpen] = useState(false);
  const [coords, setCoords] = useState<{
    top: number;
    left: number;
    arrowOffset: number;
  } | null>(null);

  const updatePosition = useCallback(() => {
    const btn = buttonRef.current;
    if (!btn || typeof window === "undefined") return;
    const rect = btn.getBoundingClientRect();
    const measuredWidth = popoverRef.current?.offsetWidth || FALLBACK_POPOVER_WIDTH;
    const centerX = rect.left + rect.width / 2;
    const minLeft = VIEWPORT_PADDING;
    const maxLeft = Math.max(
      VIEWPORT_PADDING,
      window.innerWidth - measuredWidth - VIEWPORT_PADDING
    );
    const left = Math.max(minLeft, Math.min(centerX - measuredWidth / 2, maxLeft));
    const arrowOffset = Math.max(12, Math.min(centerX - left, measuredWidth - 12));
    setCoords({
      top: Math.round(rect.bottom + 7),
      left: Math.round(left),
      arrowOffset: Math.round(arrowOffset),
    });
  }, []);

  useLayoutEffect(() => {
    if (isOpen) {
      updatePosition();
    }
  }, [isOpen, updatePosition]);

  useEffect(() => {
    if (!isOpen) return;

    updatePosition();

    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (
        (buttonRef.current && target && buttonRef.current.contains(target)) ||
        (popoverRef.current && target && popoverRef.current.contains(target))
      ) {
        return;
      }
      setIsOpen(false);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setIsOpen(false);
    };

    const handleOtherOpen = (e: Event) => {
      const custom = e as CustomEvent<{ id?: string }>;
      if (custom.detail?.id !== instanceId) {
        setIsOpen(false);
      }
    };

    const handleCloseOnMove = () => setIsOpen(false);

    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    window.addEventListener(POPOVER_OPEN_EVENT, handleOtherOpen);
    window.addEventListener("scroll", handleCloseOnMove, true);
    window.addEventListener("resize", handleCloseOnMove);

    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener(POPOVER_OPEN_EVENT, handleOtherOpen);
      window.removeEventListener("scroll", handleCloseOnMove, true);
      window.removeEventListener("resize", handleCloseOnMove);
    };
  }, [isOpen, instanceId, updatePosition]);

  if (variant === "emoji-pill") {
    const minimalAge = badge.isGuest ? "Guest" : badge.ageLabel;

    return (
      <>
        <button
          ref={buttonRef}
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            if (!isOpen) {
              updatePosition();
              window.dispatchEvent(
                new CustomEvent(POPOVER_OPEN_EVENT, { detail: { id: instanceId } })
              );
            }
            setIsOpen((prev) => !prev);
          }}
          title={badge.tooltip}
          aria-label={badge.tooltip}
          aria-expanded={isOpen}
          className={`w-5 h-5 sm:w-6 sm:h-6 rounded-full border box-border inline-flex items-center justify-center select-none shrink-0 shadow-xs cursor-pointer transition-colors duration-150 hover:brightness-110 active:scale-95 bg-[#161926]/85 ${badge.pillClass} ${badge.ringClass} ${
            isOpen ? "ring-2 ring-white/30" : ""
          } ${className}`}
        >
          <span
            aria-hidden="true"
            style={EMOJI_FONT_STYLE}
            className={`inline-flex items-center justify-center leading-none ${badge.emojiSizeClass} ${badge.animClass}`}
          >
            {badge.emoji}
          </span>
        </button>

        {isOpen &&
          coords &&
          typeof document !== "undefined" &&
          createPortal(
            <div
              ref={popoverRef}
              role="status"
              onClick={(e) => e.stopPropagation()}
              style={{
                position: "fixed",
                top: coords.top,
                left: coords.left,
                zIndex: 9999,
              }}
              className="w-max max-w-[220px] rounded-xl bg-[#131622] border border-white/15 px-3 py-1.5 shadow-[0_10px_28px_rgba(0,0,0,0.65)] text-left pointer-events-auto pack-popover-in"
            >
              {/* Small upward caret pointing to the emoji */}
              <div
                style={{ left: coords.arrowOffset - 4 }}
                className="absolute -top-[5px] w-2 h-2 rotate-45 bg-[#131622] border-l border-t border-white/15"
              />
              <div className="flex items-center gap-1.5 whitespace-nowrap">
                <span
                  aria-hidden="true"
                  style={EMOJI_FONT_STYLE}
                  className="text-sm leading-none shrink-0"
                >
                  {badge.emoji}
                </span>
                <span className="text-[11px] font-semibold text-white">
                  {badge.fullCaption}
                </span>
                <span className="text-[10px] font-medium text-slate-400">
                  • {minimalAge}
                </span>
              </div>
            </div>,
            document.body
          )}
      </>
    );
  }

  if (variant === "icon") {
    return (
      <span
        title={badge.tooltip}
        aria-label={badge.tooltip}
        style={EMOJI_FONT_STYLE}
        className={`inline-flex items-center justify-center leading-none select-none shrink-0 ${
          size === "xs" ? "text-xs" : "text-sm"
        } ${className}`}
      >
        <span aria-hidden="true">{badge.emoji}</span>
      </span>
    );
  }

  if (variant === "full") {
    return (
      <span
        title={badge.tooltip}
        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-[11px] font-semibold tracking-wide select-none shrink-0 ${badge.pillClass} ${className}`}
      >
        <span aria-hidden="true" style={EMOJI_FONT_STYLE} className="text-sm leading-none">
          {badge.emoji}
        </span>
        <span>{badge.fullCaption}</span>
        <span className="opacity-70 font-medium">
          • {badge.isGuest ? "Guest" : badge.joinedAgoText || badge.ageLabel}
        </span>
      </span>
    );
  }

  const sizeClass =
    size === "xs"
      ? "px-1.5 py-[1px] text-[9px] sm:text-[10px] gap-1"
      : "px-2 py-0.5 text-[10px] sm:text-[11px] gap-1";

  return (
    <span
      title={badge.tooltip}
      className={`inline-flex items-center rounded-full border font-semibold tracking-tight select-none shrink-0 leading-tight ${sizeClass} ${badge.pillClass} ${className}`}
    >
      <span
        aria-hidden="true"
        style={EMOJI_FONT_STYLE}
        className="text-xs sm:text-[13px] leading-none"
      >
        {badge.emoji}
      </span>
      <span className="truncate max-w-[68px]">{badge.shortCaption}</span>
    </span>
  );
}
