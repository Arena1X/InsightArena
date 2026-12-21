"use client";

import {
  X,
  Minus,
  Plus,
  ShoppingCart,
  Loader2,
  Check,
  AlertCircle,
} from "lucide-react";
import { usePredictionSlip } from "@/context/PredictionSlipContext";

export function PredictionSlipFloatingButton() {
  const { itemCount, toggleSlip, isOpen } = usePredictionSlip();

  if (isOpen) return null;

  return (
    <button
      onClick={toggleSlip}
      className="fixed bottom-6 right-6 z-50 flex items-center gap-2 rounded-full bg-orange-500 px-5 py-3 text-white shadow-lg hover:bg-orange-400 transition-all"
      aria-label={`Open prediction slip (${itemCount} items)`}
    >
      <ShoppingCart className="h-5 w-5" />
      <span className="font-semibold">{itemCount}</span>
    </button>
  );
}

export function PredictionSlipPanel() {
  const {
    items,
    totalStake,
    totalPayout,
    itemCount,
    isOpen,
    closeSlip,
    removeItem,
    updateAmount,
    submissions,
    isSubmitting,
    slipError,
    submitSlip,
    clearSubmissions,
  } = usePredictionSlip();

  if (!isOpen) return null;

  const confirmedCount = submissions.filter(
    (submission) => submission.status === "confirmed",
  ).length;
  // Failed submissions are back in `items`, so they are shown there instead.
  const failures = new Map(
    submissions
      .filter((submission) => submission.status === "failed")
      .map((submission) => [submission.item.marketId, submission.error]),
  );
  const placed = submissions.filter(
    (submission) => submission.status !== "failed",
  );

  function handleDone() {
    clearSubmissions();
    closeSlip();
  }

  return (
    <>
      <div
        className="fixed inset-0 z-40 bg-black/50 backdrop-blur-sm"
        onClick={closeSlip}
      />

      <div className="fixed bottom-0 right-0 z-50 flex h-full w-full max-w-md flex-col border-l border-white/10 bg-slate-900 shadow-2xl">
        <div className="flex items-center justify-between border-b border-white/10 px-6 py-4">
          <div>
            <h2 className="text-lg font-semibold text-white">
              Prediction Slip
            </h2>
            <p className="text-sm text-slate-400">
              {itemCount} market{itemCount !== 1 ? "s" : ""}
            </p>
          </div>
          <button
            onClick={closeSlip}
            className="rounded-lg p-2 text-slate-400 hover:bg-white/10 hover:text-white transition"
            aria-label="Close slip"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {slipError && (
          <p
            role="alert"
            className="border-b border-rose-500/20 bg-rose-500/10 px-6 py-3 text-sm text-rose-300"
          >
            {slipError}
          </p>
        )}

        {items.length === 0 && submissions.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-4 p-8 text-center">
            <ShoppingCart className="h-12 w-12 text-slate-600" />
            <p className="text-lg font-medium text-slate-400">
              Your slip is empty
            </p>
            <p className="text-sm text-slate-500">
              Click &quot;Predict&quot; on any market to add it here.
            </p>
          </div>
        ) : (
          <>
            <div className="flex-1 overflow-y-auto p-4 space-y-3">
              {submissions.length > 0 && (
                <p role="status" className="text-sm text-slate-300">
                  {isSubmitting
                    ? `Submitting ${submissions.length} prediction${submissions.length !== 1 ? "s" : ""}…`
                    : `${confirmedCount} placed, ${failures.size} failed`}
                </p>
              )}
              {placed.map(({ item, status }) => (
                <div
                  key={`submission-${item.marketId}`}
                  className="flex items-center justify-between gap-3 rounded-xl border border-emerald-500/20 bg-emerald-500/5 p-4"
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium text-white">
                      {item.marketTitle}
                    </p>
                    <p className="mt-1 text-xs text-slate-400">
                      {item.outcome} · {item.amount.toFixed(2)} XLM
                    </p>
                  </div>
                  <span className="flex shrink-0 items-center gap-1.5 text-xs font-medium text-emerald-400">
                    {status === "pending" ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" />
                        Confirming…
                      </>
                    ) : (
                      <>
                        <Check className="h-4 w-4" />
                        Placed
                      </>
                    )}
                  </span>
                </div>
              ))}
              {items.map((item) => (
                <div
                  key={item.marketId}
                  className={`rounded-xl border bg-white/5 p-4 ${
                    failures.has(item.marketId)
                      ? "border-rose-500/40"
                      : "border-white/10"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-white truncate">
                        {item.marketTitle}
                      </p>
                      <div className="mt-1 flex items-center gap-2 text-xs text-slate-400">
                        <span className="rounded-full bg-white/10 px-2 py-0.5">
                          {item.category}
                        </span>
                        <span className="rounded-full bg-orange-500/10 px-2 py-0.5 text-orange-300">
                          {item.outcome}
                        </span>
                        <span className="text-slate-500">
                          {item.odds.toFixed(2)}x
                        </span>
                      </div>
                    </div>
                    <button
                      onClick={() => removeItem(item.marketId)}
                      className="rounded p-1 text-slate-500 hover:text-rose-400 hover:bg-white/10 transition"
                      aria-label={`Remove ${item.marketTitle}`}
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>

                  <div className="mt-3 flex items-center gap-3">
                    <button
                      onClick={() =>
                        updateAmount(item.marketId, item.amount - 10)
                      }
                      className="rounded-lg border border-white/10 p-1.5 text-slate-400 hover:border-white/30 hover:text-white transition"
                      aria-label="Decrease stake"
                    >
                      <Minus className="h-4 w-4" />
                    </button>
                    <div className="flex-1">
                      <input
                        type="number"
                        value={item.amount}
                        onChange={(e) =>
                          updateAmount(
                            item.marketId,
                            parseFloat(e.target.value) || 1,
                          )
                        }
                        className="w-full rounded-lg border border-white/10 bg-slate-950 px-3 py-1.5 text-center text-sm text-white outline-none focus:border-orange-400"
                        min={1}
                        aria-label="Stake amount"
                      />
                    </div>
                    <button
                      onClick={() =>
                        updateAmount(item.marketId, item.amount + 10)
                      }
                      className="rounded-lg border border-white/10 p-1.5 text-slate-400 hover:border-white/30 hover:text-white transition"
                      aria-label="Increase stake"
                    >
                      <Plus className="h-4 w-4" />
                    </button>
                    <span className="w-16 text-right text-sm font-medium text-slate-300">
                      {(item.amount * item.odds).toFixed(0)} XLM
                    </span>
                  </div>

                  {failures.has(item.marketId) && (
                    <p className="mt-3 flex items-start gap-2 text-xs text-rose-300">
                      <AlertCircle className="h-4 w-4 shrink-0" />
                      <span>Not placed: {failures.get(item.marketId)}</span>
                    </p>
                  )}
                </div>
              ))}
            </div>

            {items.length > 0 ? (
              <div className="border-t border-white/10 px-6 py-4 space-y-3">
                <div className="flex justify-between text-sm">
                  <span className="text-slate-400">Total Stake</span>
                  <span className="font-semibold text-white">
                    {totalStake.toFixed(2)} XLM
                  </span>
                </div>
                <div className="flex justify-between text-sm">
                  <span className="text-slate-400">Est. Payout</span>
                  <span className="font-semibold text-emerald-400">
                    {totalPayout.toFixed(2)} XLM
                  </span>
                </div>
                <div className="flex justify-between text-sm border-t border-white/5 pt-3">
                  <span className="text-slate-400">Profit</span>
                  <span className="font-semibold text-emerald-400">
                    +{(totalPayout - totalStake).toFixed(2)} XLM
                  </span>
                </div>
                <button
                  onClick={() => void submitSlip()}
                  disabled={isSubmitting}
                  className="w-full rounded-full bg-orange-500 py-3 text-sm font-semibold text-white hover:bg-orange-400 disabled:opacity-60 transition mt-2"
                >
                  {isSubmitting ? (
                    <span className="flex items-center justify-center gap-2">
                      <Loader2 className="h-4 w-4 animate-spin" />
                      Confirming…
                    </span>
                  ) : (
                    `Confirm ${itemCount} Prediction${itemCount !== 1 ? "s" : ""}`
                  )}
                </button>
              </div>
            ) : (
              <div className="border-t border-white/10 px-6 py-4">
                <button
                  onClick={handleDone}
                  disabled={isSubmitting}
                  className="w-full rounded-full bg-orange-500 py-3 text-sm font-semibold text-white hover:bg-orange-400 disabled:opacity-60 transition"
                >
                  {isSubmitting ? "Confirming…" : "Done"}
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </>
  );
}
