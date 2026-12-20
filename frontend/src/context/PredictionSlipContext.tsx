"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { submitPredictionBatch, type BatchPredictionRequest } from "@/lib/api";
import { ToastContext } from "./ToastContext";
import { useWallet } from "./WalletContext";

export const DEFAULT_MAX_SLIP_ITEMS = 10;

const STROOPS_PER_XLM = 10_000_000;

export interface SlipItem {
  marketId: string;
  marketTitle: string;
  category: string;
  outcome: string;
  odds: number;
  amount: number;
}

export type SlipSubmissionStatus = "pending" | "confirmed" | "failed";

/** Outcome of one market in the most recent batch submission. */
export interface SlipSubmission {
  item: SlipItem;
  status: SlipSubmissionStatus;
  error?: string;
}

export interface PredictionSlipContextValue {
  items: SlipItem[];
  /** Per-item status of the most recent batch; failed items are also back in `items`. */
  submissions: SlipSubmission[];
  isSubmitting: boolean;
  totalStake: number;
  totalPayout: number;
  itemCount: number;
  maxItems: number;
  slipError: string | null;
  clearSlipError: () => void;
  isOpen: boolean;
  openSlip: () => void;
  closeSlip: () => void;
  toggleSlip: () => void;
  addItem: (item: Omit<SlipItem, "amount">) => boolean;
  removeItem: (marketId: string) => void;
  updateAmount: (marketId: string, amount: number) => void;
  restoreItem: (item: SlipItem) => void;
  clearSlip: () => void;
  /**
   * Submits every item in the slip as one batch and resolves with the per-item
   * outcomes. Resolves with an empty array when nothing was submitted.
   */
  submitSlip: () => Promise<SlipSubmission[]>;
  /** Dismisses the results of a finished batch. */
  clearSubmissions: () => void;
}

const DEFAULT_CONTEXT_VALUE: PredictionSlipContextValue = {
  items: [],
  submissions: [],
  isSubmitting: false,
  totalStake: 0,
  totalPayout: 0,
  itemCount: 0,
  maxItems: DEFAULT_MAX_SLIP_ITEMS,
  slipError: null,
  clearSlipError: () => {},
  isOpen: false,
  openSlip: () => {},
  closeSlip: () => {},
  toggleSlip: () => {},
  addItem: () => false,
  removeItem: () => {},
  updateAmount: () => {},
  restoreItem: () => {},
  clearSlip: () => {},
  submitSlip: async () => [],
  clearSubmissions: () => {},
};

const PredictionSlipContext = createContext<PredictionSlipContextValue>(
  DEFAULT_CONTEXT_VALUE,
);

const STORAGE_KEY = "insightarena.prediction_slip";

function readStoredSlip(): SlipItem[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeStoredSlip(items: SlipItem[]) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
  } catch {
  }
}

function buildBatchRequest(items: SlipItem[]): BatchPredictionRequest {
  return {
    predictions: items.map((item) => ({
      market_id: item.marketId,
      chosen_outcome: item.outcome,
      stake_amount_stroops: String(Math.round(item.amount * STROOPS_PER_XLM)),
      clientIdempotencyKey: crypto.randomUUID(),
    })),
    clientIdempotencyKey: crypto.randomUUID(),
    atomic: false,
  };
}

export function PredictionSlipProvider({
  children,
  maxItems = DEFAULT_MAX_SLIP_ITEMS,
}: {
  children: React.ReactNode;
  maxItems?: number;
}) {
  const effectiveMaxItems = Math.max(1, Math.floor(maxItems));
  const { token } = useWallet();
  const toast = useContext(ToastContext);
  const [items, setItems] = useState<SlipItem[]>([]);
  const itemsRef = useRef<SlipItem[]>([]);
  const [submissions, setSubmissions] = useState<SlipSubmission[]>([]);
  const submissionsRef = useRef<SlipSubmission[]>([]);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const isSubmittingRef = useRef(false);
  // Kept when a request fails outright, so resubmitting an unchanged slip
  // reuses its idempotency keys instead of risking a double placement.
  const unresolvedRequestRef = useRef<{
    signature: string;
    request: BatchPredictionRequest;
  } | null>(null);
  const [slipError, setSlipError] = useState<string | null>(null);
  const [isOpen, setIsOpen] = useState(false);
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => {
    const stored = readStoredSlip().slice(0, effectiveMaxItems);
    if (stored.length > 0) {
      itemsRef.current = stored;
      setItems(stored);
    }
    setHydrated(true);
  }, [effectiveMaxItems]);

  useEffect(() => {
    if (hydrated) {
      // Pending items stay in storage so a reload mid-request can't lose them.
      const pendingItems = submissions
        .filter((submission) => submission.status === "pending")
        .map((submission) => submission.item);
      writeStoredSlip([...pendingItems, ...items]);
    }
  }, [items, submissions, hydrated]);

  const commitSubmissions = useCallback((next: SlipSubmission[]) => {
    submissionsRef.current = next;
    setSubmissions(next);
  }, []);

  const forgetFailure = useCallback(
    (marketId: string) => {
      const next = submissionsRef.current.filter(
        (submission) =>
          submission.status !== "failed" ||
          submission.item.marketId !== marketId,
      );
      if (next.length !== submissionsRef.current.length) {
        commitSubmissions(next);
      }
    },
    [commitSubmissions],
  );

  const clearSlipError = useCallback(() => {
    setSlipError(null);
  }, []);

  const addItem = useCallback(
    (item: Omit<SlipItem, "amount">): boolean => {
      const current = itemsRef.current;
      const pending = submissionsRef.current.filter(
        (submission) => submission.status === "pending",
      );
      if (pending.some(({ item: sent }) => sent.marketId === item.marketId)) {
        setSlipError("Your prediction on this market is already being submitted.");
        return false;
      }

      const existing = current.find((i) => i.marketId === item.marketId);
      if (existing) {
        const next = current.map((i) =>
          i.marketId === item.marketId
            ? { ...i, outcome: item.outcome, odds: item.odds }
            : i,
        );
        itemsRef.current = next;
        setItems(next);
        forgetFailure(item.marketId);
        setSlipError(null);
        setIsOpen(true);
        return true;
      }

      // Pending items count towards the cap because a failure returns them.
      if (current.length + pending.length >= effectiveMaxItems) {
        setSlipError(
          `Maximum of ${effectiveMaxItems} item${effectiveMaxItems === 1 ? "" : "s"} allowed in the prediction slip. Remove an item to add another.`,
        );
        return false;
      }

      const next = [...current, { ...item, amount: 10 }];
      itemsRef.current = next;
      setItems(next);
      setSlipError(null);
      setIsOpen(true);
      return true;
    },
    [effectiveMaxItems, forgetFailure],
  );

  const removeItem = useCallback(
    (marketId: string) => {
      const next = itemsRef.current.filter((i) => i.marketId !== marketId);
      itemsRef.current = next;
      setItems(next);
      forgetFailure(marketId);
      setSlipError(null);
    },
    [forgetFailure],
  );

  const updateAmount = useCallback((marketId: string, amount: number) => {
    const next = itemsRef.current.map((i) =>
      i.marketId === marketId ? { ...i, amount: Math.max(1, amount) } : i,
    );
    itemsRef.current = next;
    setItems(next);
  }, []);

  const restoreItem = useCallback(
    (item: SlipItem) => {
      const withoutStaleCopy = itemsRef.current.filter(
        (candidate) => candidate.marketId !== item.marketId,
      );
      if (withoutStaleCopy.length >= effectiveMaxItems) {
        setSlipError(
          `Maximum of ${effectiveMaxItems} item${effectiveMaxItems === 1 ? "" : "s"} allowed in the prediction slip. Remove an item to add another.`,
        );
        return;
      }
      const next = [...withoutStaleCopy, { ...item }];
      itemsRef.current = next;
      setItems(next);
      setSlipError(null);
      setIsOpen(true);
    },
    [effectiveMaxItems],
  );

  const clearSubmissions = useCallback(() => {
    commitSubmissions(
      submissionsRef.current.filter(
        (submission) => submission.status === "pending",
      ),
    );
  }, [commitSubmissions]);

  const clearSlip = useCallback(() => {
    itemsRef.current = [];
    setItems([]);
    clearSubmissions();
    setSlipError(null);
  }, [clearSubmissions]);

  const submitSlip = useCallback(async (): Promise<SlipSubmission[]> => {
    const batch = itemsRef.current;
    // The ref, unlike state, also blocks a second call in the same render.
    if (isSubmittingRef.current || batch.length === 0) return [];
    if (!token) {
      toast?.error("Connect your wallet to submit predictions.");
      return [];
    }

    isSubmittingRef.current = true;
    setIsSubmitting(true);
    setSlipError(null);

    // Optimistically treat the whole batch as placed.
    itemsRef.current = [];
    setItems([]);
    commitSubmissions(batch.map((item) => ({ item, status: "pending" })));

    const signature = JSON.stringify(batch);
    const unresolved = unresolvedRequestRef.current;
    const request =
      unresolved?.signature === signature
        ? unresolved.request
        : buildBatchRequest(batch);

    let settled: SlipSubmission[];
    try {
      const { results } = await submitPredictionBatch(request, {
        headers: { Authorization: `Bearer ${token}` },
      });
      settled = batch.map((item, index) => {
        const result = results.find((candidate) => candidate.index === index);
        return result?.status === "fulfilled"
          ? { item, status: "confirmed" }
          : {
              item,
              status: "failed",
              error: result?.error || "Failed to place prediction",
            };
      });
      unresolvedRequestRef.current = null;
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to place prediction";
      settled = batch.map((item) => ({
        item,
        status: "failed",
        error: message,
      }));
      unresolvedRequestRef.current = { signature, request };
    }

    // Roll failed items back into the slip, keeping any added in the meantime.
    const failed = settled.filter(({ status }) => status === "failed");
    const nextItems = [...failed.map(({ item }) => item), ...itemsRef.current];
    itemsRef.current = nextItems;
    setItems(nextItems);
    commitSubmissions(settled);
    isSubmittingRef.current = false;
    setIsSubmitting(false);

    if (failed.length === 0) {
      toast?.success(
        settled.length === 1
          ? "Prediction placed successfully"
          : `${settled.length} predictions placed successfully`,
      );
    } else if (settled.length === 1) {
      toast?.error(`${failed[0].error} — your prediction was not placed.`, {
        title: "Prediction rolled back",
      });
    } else {
      toast?.error(
        `${failed.length} of ${settled.length} predictions failed and were returned to your slip.`,
        { title: "Predictions rolled back" },
      );
    }

    return settled;
  }, [token, toast, commitSubmissions]);

  const openSlip = useCallback(() => setIsOpen(true), []);
  const closeSlip = useCallback(() => setIsOpen(false), []);
  const toggleSlip = useCallback(() => setIsOpen((prev) => !prev), []);

  const totalStake = useMemo(
    () => items.reduce((sum, i) => sum + i.amount, 0),
    [items],
  );

  const totalPayout = useMemo(
    () => items.reduce((sum, i) => sum + i.amount * i.odds, 0),
    [items],
  );

  const value = useMemo<PredictionSlipContextValue>(
    () => ({
      items,
      submissions,
      isSubmitting,
      totalStake,
      totalPayout,
      itemCount: items.length,
      maxItems: effectiveMaxItems,
      slipError,
      clearSlipError,
      isOpen,
      openSlip,
      closeSlip,
      toggleSlip,
      addItem,
      removeItem,
      updateAmount,
      restoreItem,
      clearSlip,
      submitSlip,
      clearSubmissions,
    }),
    [
      items,
      submissions,
      isSubmitting,
      totalStake,
      totalPayout,
      effectiveMaxItems,
      slipError,
      clearSlipError,
      isOpen,
      openSlip,
      closeSlip,
      toggleSlip,
      addItem,
      removeItem,
      updateAmount,
      restoreItem,
      clearSlip,
      submitSlip,
      clearSubmissions,
    ],
  );

  return (
    <PredictionSlipContext.Provider value={value}>
      {children}
    </PredictionSlipContext.Provider>
  );
}

export function usePredictionSlip() {
  const context = useContext(PredictionSlipContext);
  if (!context) {
    throw new Error(
      "usePredictionSlip must be used within PredictionSlipProvider",
    );
  }
  return context;
}
