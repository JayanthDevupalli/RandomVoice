"use client";

import { useState, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "framer-motion";
import {
  AlertTriangle,
  AtSign,
  Check,
  CheckCircle2,
  Clock,
  Loader2,
  X,
  XCircle,
} from "lucide-react";
import { supabase } from "@/lib/supabase";
import {
  MAX_USERNAME_CHANGES_PER_MONTH,
  sanitizeUsernameInput,
  validateUsernameFormat,
} from "@/lib/username-utils";

interface ChangeUsernameModalProps {
  isOpen: boolean;
  currentUsername: string;
  onClose: () => void;
  onSuccess: (newUsername: string) => void;
}

interface QuotaState {
  loaded: boolean;
  remaining: number;
  maxChanges: number;
  changesUsed: number;
  nextAvailableAt: string | null;
  migrationPending?: boolean;
}

export function ChangeUsernameModal({
  isOpen,
  currentUsername,
  onClose,
  onSuccess,
}: ChangeUsernameModalProps) {
  const [mounted, setMounted] = useState(false);
  const [input, setInput] = useState(currentUsername);
  const [quota, setQuota] = useState<QuotaState>({
    loaded: false,
    remaining: MAX_USERNAME_CHANGES_PER_MONTH,
    maxChanges: MAX_USERNAME_CHANGES_PER_MONTH,
    changesUsed: 0,
    nextAvailableAt: null,
  });
  const [availability, setAvailability] = useState<{
    checking: boolean;
    available: boolean | null;
    reason?: string;
  }>({ checking: false, available: null });
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const latestCheckRef = useRef(0);

  useEffect(() => {
    setMounted(true);
  }, []);

  // Reset modal state & fetch fresh server quota on open
  useEffect(() => {
    if (!isOpen) return;
    setInput(currentUsername);
    setSubmitError(null);
    setAvailability({ checking: false, available: null });

    let cancelled = false;
    (async () => {
      try {
        const {
          data: { session },
        } = await supabase.auth.getSession();
        if (!session?.access_token) return;

        const res = await fetch("/api/account/username", {
          headers: { Authorization: `Bearer ${session.access_token}` },
          cache: "no-store",
        });
        const data = await res.json();
        if (!cancelled && res.ok) {
          setQuota({
            loaded: true,
            remaining:
              typeof data.remaining === "number"
                ? data.remaining
                : MAX_USERNAME_CHANGES_PER_MONTH,
            maxChanges: data.maxChanges ?? MAX_USERNAME_CHANGES_PER_MONTH,
            changesUsed: data.changesUsed ?? 0,
            nextAvailableAt: data.nextAvailableAt || null,
            migrationPending: Boolean(data.migrationPending),
          });
        } else if (!cancelled) {
          setQuota((prev) => ({ ...prev, loaded: true }));
        }
      } catch {
        if (!cancelled) {
          setQuota((prev) => ({ ...prev, loaded: true }));
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [isOpen, currentUsername]);

  // Debounced live format + availability validation
  useEffect(() => {
    if (!isOpen) return;
    const trimmed = input.trim();

    if (!trimmed || trimmed === currentUsername) {
      setAvailability({ checking: false, available: null });
      return;
    }

    const format = validateUsernameFormat(trimmed);
    if (!format.valid) {
      setAvailability({
        checking: false,
        available: false,
        reason: format.error,
      });
      return;
    }

    if (trimmed.toLowerCase() === currentUsername.toLowerCase()) {
      setAvailability({ checking: false, available: true });
      return;
    }

    const reqId = ++latestCheckRef.current;
    setAvailability({ checking: true, available: null });

    const timer = setTimeout(async () => {
      try {
        const {
          data: { session },
        } = await supabase.auth.getSession();
        if (!session?.access_token) return;

        const res = await fetch(
          `/api/account/username?check=${encodeURIComponent(trimmed)}`,
          {
            headers: { Authorization: `Bearer ${session.access_token}` },
            cache: "no-store",
          }
        );
        const data = await res.json();
        if (latestCheckRef.current === reqId) {
          setAvailability({
            checking: false,
            available: Boolean(data.available),
            reason: data.reason,
          });
        }
      } catch {
        if (latestCheckRef.current === reqId) {
          setAvailability({ checking: false, available: null });
        }
      }
    }, 320);

    return () => clearTimeout(timer);
  }, [input, currentUsername, isOpen]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting || quota.remaining <= 0) return;

    const validation = validateUsernameFormat(input);
    if (!validation.valid) {
      setSubmitError(validation.error || "Invalid username.");
      return;
    }
    if (validation.clean === currentUsername) {
      setSubmitError("Enter a different username than your current one.");
      return;
    }

    setIsSubmitting(true);
    setSubmitError(null);

    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (!session?.access_token) {
        setSubmitError("Your session expired. Please log in again.");
        setIsSubmitting(false);
        return;
      }

      const res = await fetch("/api/account/username", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({ newUsername: validation.clean }),
      });

      const data = await res.json();
      if (!res.ok || !data.success) {
        if (typeof data.remaining === "number") {
          setQuota((prev) => ({
            ...prev,
            remaining: data.remaining,
            nextAvailableAt: data.nextAvailableAt || prev.nextAvailableAt,
          }));
        }
        setSubmitError(data.error || "Could not update username.");
        setIsSubmitting(false);
        return;
      }

      // Refresh auth JWT so updated email/metadata stays synced
      try {
        await supabase.auth.refreshSession();
      } catch {}

      // Sync active room if user is currently inside a Junction
      try {
        const {
          data: { session: freshSession },
        } = await supabase.auth.getSession();
        if (freshSession?.access_token) {
          fetch("/api/account/sync-room-profile", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${freshSession.access_token}`,
            },
            body: JSON.stringify({}),
          }).catch(() => {});
        }
      } catch {}

      onSuccess(data.newUsername);
      onClose();
    } catch {
      setSubmitError("Network error while updating username. Please try again.");
    } finally {
      setIsSubmitting(false);
    }
  };

  if (!mounted) return null;

  const isChanged = input.trim().length > 0 && input.trim() !== currentUsername;
  const formatValid = validateUsernameFormat(input).valid;
  const canSubmit =
    !isSubmitting &&
    quota.loaded &&
    !quota.migrationPending &&
    quota.remaining > 0 &&
    isChanged &&
    formatValid &&
    availability.available !== false &&
    !availability.checking;

  const formattedResetDate = quota.nextAvailableAt
    ? new Date(quota.nextAvailableAt).toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
        year: "numeric",
      })
    : null;

  return createPortal(
    <AnimatePresence>
      {isOpen && (
        <div className="fixed inset-0 z-[110] flex items-center justify-center p-4">
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="absolute inset-0 bg-black/70 backdrop-blur-sm"
            onClick={isSubmitting ? undefined : onClose}
          />

          <motion.div
            initial={{ opacity: 0, scale: 0.95, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.95, y: 8 }}
            className="relative w-full max-w-md bg-[#12131A] border border-white/10 rounded-2xl shadow-2xl overflow-hidden"
          >
            {/* Header */}
            <div className="px-5 py-4 border-b border-white/10 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-indigo-600/20 border border-indigo-500/30 text-indigo-400 flex items-center justify-center">
                  <AtSign size={18} />
                </div>
                <div>
                  <h2 className="text-base font-bold text-white">Change Username</h2>
                  <p className="text-[11px] text-slate-400">
                    Update your unique @handle &amp; login ID
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={onClose}
                disabled={isSubmitting}
                className="w-8 h-8 rounded-full bg-white/5 hover:bg-white/10 text-slate-400 hover:text-white flex items-center justify-center transition-colors cursor-pointer"
                aria-label="Close"
              >
                <X size={16} />
              </button>
            </div>

            <form onSubmit={handleSubmit} className="p-5 space-y-4">
              {/* Monthly Quota Pill */}
              <div
                className={`p-3 rounded-xl border flex items-center justify-between gap-2 text-xs ${
                  quota.remaining === 0
                    ? "bg-rose-500/10 border-rose-500/25 text-rose-300"
                    : quota.remaining === 1
                    ? "bg-amber-500/10 border-amber-500/25 text-amber-300"
                    : "bg-indigo-500/10 border-indigo-500/25 text-indigo-200"
                }`}
              >
                <div className="flex items-center gap-2 min-w-0">
                  <Clock size={14} className="shrink-0" />
                  <span className="font-semibold truncate">
                    {quota.loaded
                      ? quota.remaining > 0
                        ? `${quota.remaining} of ${quota.maxChanges} changes left this month`
                        : `Monthly limit reached (0/${quota.maxChanges} left)`
                      : "Checking monthly quota..."}
                  </span>
                </div>
                {quota.remaining === 0 && formattedResetDate && (
                  <span className="text-[10px] font-mono shrink-0 opacity-90">
                    Resets {formattedResetDate}
                  </span>
                )}
              </div>

              {quota.migrationPending && (
                <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/25 text-amber-300 text-xs flex items-start gap-2">
                  <AlertTriangle size={14} className="shrink-0 mt-0.5" />
                  <span>
                    Database migration for username changes has not been applied yet.
                  </span>
                </div>
              )}

              {submitError && (
                <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/25 text-rose-300 text-xs">
                  {submitError}
                </div>
              )}

              {/* New Username Input */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-semibold text-slate-300">
                    New Username
                  </label>
                  <span className="text-[10px] font-mono text-slate-500">
                    {input.length}/20
                  </span>
                </div>

                <div className="relative">
                  <span className="absolute inset-y-0 left-0 pl-3.5 flex items-center text-indigo-400 font-bold text-sm pointer-events-none">
                    @
                  </span>
                  <input
                    type="text"
                    value={input}
                    disabled={quota.remaining <= 0 || isSubmitting}
                    maxLength={20}
                    onChange={(e) =>
                      setInput(sanitizeUsernameInput(e.target.value))
                    }
                    placeholder="new_username"
                    autoComplete="off"
                    spellCheck={false}
                    className="w-full pl-8 pr-9 py-2.5 bg-black/40 border border-white/10 rounded-xl text-sm font-semibold text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/50 focus:border-indigo-500 disabled:opacity-50"
                  />
                  <div className="absolute inset-y-0 right-0 pr-3 flex items-center pointer-events-none">
                    {availability.checking && (
                      <Loader2 size={15} className="animate-spin text-slate-400" />
                    )}
                    {!availability.checking && availability.available === true && (
                      <CheckCircle2 size={15} className="text-emerald-400" />
                    )}
                    {!availability.checking && availability.available === false && (
                      <XCircle size={15} className="text-rose-400" />
                    )}
                  </div>
                </div>

                {availability.reason ? (
                  <p className="text-[11px] text-rose-400">{availability.reason}</p>
                ) : availability.available === true ? (
                  <p className="text-[11px] text-emerald-400">
                    @{input.trim()} is available!
                  </p>
                ) : (
                  <p className="text-[11px] text-slate-500">
                    3–20 characters: letters, numbers, and underscores (_).
                  </p>
                )}
              </div>

              {/* Important Notice */}
              <div className="p-3 rounded-xl bg-white/[0.03] border border-white/10 text-[11px] text-slate-400 leading-relaxed space-y-1">
                <p>
                  <strong className="text-slate-200">Heads up:</strong> Your username is
                  also your <strong className="text-slate-200">login ID</strong> and{" "}
                  <strong className="text-slate-200">profile URL</strong>. Use your new
                  username next time you log in.
                </p>
              </div>

              {/* Actions */}
              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={onClose}
                  disabled={isSubmitting}
                  className="px-3.5 py-2 rounded-xl text-xs font-semibold text-slate-300 hover:bg-white/5 transition-colors cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={!canSubmit}
                  className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:bg-white/10 disabled:text-slate-500 text-white text-xs font-bold transition-all cursor-pointer disabled:cursor-not-allowed"
                >
                  {isSubmitting ? (
                    <Loader2 size={14} className="animate-spin" />
                  ) : (
                    <Check size={14} />
                  )}
                  <span>Save Username</span>
                </button>
              </div>
            </form>
          </motion.div>
        </div>
      )}
    </AnimatePresence>,
    document.body
  );
}
