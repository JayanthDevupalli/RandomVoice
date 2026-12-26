"use client";

import React, { useEffect, useRef, useState } from "react";
import { Check, ChevronDown } from "lucide-react";

export interface AdminSelectOption<T extends string = string> {
  value: T;
  label: string;
  count?: number;
  dotClass?: string;
  icon?: React.ReactNode;
  accentClass?: string;
}

interface AdminSelectProps<T extends string = string> {
  value: T;
  onChange: (value: T) => void;
  options: ReadonlyArray<AdminSelectOption<T>>;
  label?: string;
  leadingIcon?: React.ReactNode;
  align?: "left" | "right";
  size?: "sm" | "md";
  fullWidth?: boolean;
  className?: string;
  triggerClassName?: string;
  menuClassName?: string;
  ariaLabel?: string;
}

export function AdminSelect<T extends string = string>({
  value,
  onChange,
  options,
  label,
  leadingIcon,
  align = "left",
  size = "md",
  fullWidth = false,
  className = "",
  triggerClassName = "",
  menuClassName = "",
  ariaLabel,
}: AdminSelectProps<T>) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const selected = options.find((o) => o.value === value) || options[0];

  useEffect(() => {
    if (!open) return;

    const handleOutside = (e: MouseEvent | TouchEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target as Node)
      ) {
        setOpen(false);
      }
    };

    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
      }
    };

    document.addEventListener("mousedown", handleOutside);
    document.addEventListener("touchstart", handleOutside);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      document.removeEventListener("touchstart", handleOutside);
      document.removeEventListener("keydown", handleKey);
    };
  }, [open]);

  const sizeClasses =
    size === "sm"
      ? "px-2.5 py-1.5 text-[11px] rounded-lg"
      : "px-3 py-2 text-xs rounded-xl";

  return (
    <div
      ref={containerRef}
      className={`relative ${fullWidth ? "w-full" : "inline-block"} ${className}`}
    >
      {label && (
        <span className="block text-[9px] font-bold uppercase tracking-wider text-slate-500 mb-1 pl-1">
          {label}
        </span>
      )}

      <button
        type="button"
        aria-label={ariaLabel || label || "Select option"}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
        className={`${fullWidth ? "w-full" : ""} flex items-center justify-between gap-2 ${sizeClasses} bg-[#0B0C12] hover:bg-[#141622] border transition-all cursor-pointer font-semibold text-slate-100 ${
          open
            ? "border-indigo-500/80 ring-2 ring-indigo-500/20"
            : "border-white/10 hover:border-white/20"
        } ${triggerClassName}`}
      >
        <span className="flex items-center gap-1.5 min-w-0 truncate">
          {leadingIcon && <span className="shrink-0 text-slate-400">{leadingIcon}</span>}
          {!leadingIcon && selected?.icon && (
            <span className="shrink-0">{selected.icon}</span>
          )}
          {!leadingIcon && !selected?.icon && selected?.dotClass && (
            <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${selected.dotClass}`} />
          )}
          <span className="truncate">{selected?.label}</span>
          {typeof selected?.count === "number" && (
            <span className="text-[10px] px-1.5 py-0.2 rounded-full bg-white/[0.08] text-slate-300 tabular-nums shrink-0">
              {selected.count}
            </span>
          )}
        </span>
        <ChevronDown
          size={size === "sm" ? 11 : 13}
          className={`shrink-0 text-slate-400 transition-transform duration-150 ${
            open ? "rotate-180 text-indigo-400" : ""
          }`}
        />
      </button>

      {open && (
        <div
          role="listbox"
          className={`absolute z-50 mt-1.5 min-w-[180px] ${
            fullWidth ? "w-full min-w-[165px]" : ""
          } ${
            align === "right" ? "right-0" : "left-0"
          } rounded-2xl bg-[#131520]/95 backdrop-blur-xl border border-white/15 shadow-2xl shadow-black/60 p-1.5 space-y-0.5 max-h-72 overflow-y-auto animate-in fade-in zoom-in-95 duration-100 ${menuClassName}`}
        >
          {options.map((opt) => {
            const isSelected = opt.value === value;
            return (
              <button
                key={opt.value}
                type="button"
                role="option"
                aria-selected={isSelected}
                onClick={() => {
                  onChange(opt.value);
                  setOpen(false);
                }}
                className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl text-xs font-medium transition-colors cursor-pointer text-left ${
                  isSelected
                    ? "bg-indigo-600/25 text-white border border-indigo-500/35"
                    : "text-slate-300 hover:bg-white/[0.07] hover:text-white border border-transparent"
                }`}
              >
                <span className="flex items-center gap-2 min-w-0 truncate">
                  {opt.icon ? (
                    <span className="shrink-0">{opt.icon}</span>
                  ) : opt.dotClass ? (
                    <span className={`w-2 h-2 rounded-full shrink-0 ${opt.dotClass}`} />
                  ) : null}
                  <span className={`truncate ${opt.accentClass || ""}`}>{opt.label}</span>
                </span>

                <span className="flex items-center gap-1.5 shrink-0">
                  {typeof opt.count === "number" && (
                    <span
                      className={`text-[10px] px-1.5 py-0.5 rounded-full tabular-nums font-semibold ${
                        isSelected
                          ? "bg-indigo-500/35 text-indigo-100"
                          : "bg-white/[0.06] text-slate-400"
                      }`}
                    >
                      {opt.count}
                    </span>
                  )}
                  {isSelected && <Check size={12} className="text-indigo-300 shrink-0" />}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
