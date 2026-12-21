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

import { ToastViewport } from "@/component/ui/toast";

export type ToastVariant = "success" | "error" | "info";

export interface ToastOptions {
  title?: string;
  description: string;
  variant?: ToastVariant;
  /** Milliseconds before auto-dismiss. Pass 0 to disable auto-dismiss. */
  duration?: number;
  action?: {
    label: string;
    onClick: () => void;
  };
}

export interface ToastItem
  extends Required<Pick<ToastOptions, "description" | "variant" | "duration">> {
  id: string;
  title?: string;
  action?: ToastOptions["action"];
  /** How many identical toasts have been collapsed into this one (>= 1). */
  count: number;
}

export interface ToastContextValue {
  toasts: ToastItem[];
  show: (options: ToastOptions) => string;
  dismiss: (id: string) => void;
  success: (description: string, options?: Omit<ToastOptions, "description" | "variant">) => string;
  error: (description: string, options?: Omit<ToastOptions, "description" | "variant">) => string;
  info: (description: string, options?: Omit<ToastOptions, "description" | "variant">) => string;
}

export const ToastContext = createContext<ToastContextValue | null>(null);

export const DEFAULT_TOAST_DURATION = 5000;
/** Maximum number of toasts visible at the same time. Overflow is queued. */
export const MAX_VISIBLE_TOASTS = 5;
/** Identical toasts shown within this window collapse into one. */
export const TOAST_DEDUP_WINDOW_MS = 3000;
const MAX_DEDUP_ENTRIES = 50;

let idCounter = 0;
function generateId() {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  idCounter += 1;
  return `toast-${idCounter}-${Date.now()}`;
}

/** Two toasts are considered identical when variant, title and description match. */
function toastKey(variant: ToastVariant, description: string, title?: string) {
  return `${variant}\u0000${title ?? ""}\u0000${description}`;
}

function keyOf(toast: ToastItem) {
  return toastKey(toast.variant, toast.description, toast.title);
}

interface ToastProviderProps {
  children: React.ReactNode;
  /** Override the visible-toast cap (defaults to MAX_VISIBLE_TOASTS). */
  maxVisible?: number;
  /** Override the de-duplication window (defaults to TOAST_DEDUP_WINDOW_MS). */
  dedupWindowMs?: number;
}

export function ToastProvider({
  children,
  maxVisible = MAX_VISIBLE_TOASTS,
  dedupWindowMs = TOAST_DEDUP_WINDOW_MS,
}: ToastProviderProps) {
  const cap = Math.max(1, maxVisible);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  // Refs mirror state so rapid synchronous calls see the latest values.
  const toastsRef = useRef<ToastItem[]>([]);
  const queueRef = useRef<ToastItem[]>([]);
  const timers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const recentMessages = useRef<Map<string, number>>(new Map());

  const commitVisible = useCallback((next: ToastItem[]) => {
    toastsRef.current = next;
    setToasts(next);
  }, []);

  const clearTimer = useCallback((id: string) => {
    const timer = timers.current.get(id);
    if (timer) {
      clearTimeout(timer);
      timers.current.delete(id);
    }
  }, []);

  useEffect(() => {
    const activeTimers = timers;
    return () => {
      for (const timer of activeTimers.current.values()) {
        clearTimeout(timer);
      }
      activeTimers.current.clear();
    };
  }, []);

  const scheduleDismissRef = useRef<(id: string, duration: number) => void>(() => {});

  const dismiss = useCallback(
    (id: string) => {
      clearTimer(id);
      const wasVisible = toastsRef.current.some((toast) => toast.id === id);
      if (!wasVisible) {
        queueRef.current = queueRef.current.filter((toast) => toast.id !== id);
        return;
      }

      // Free the slot and promote queued toasts (FIFO) as capacity allows.
      const next = toastsRef.current.filter((toast) => toast.id !== id);
      while (next.length < cap && queueRef.current.length > 0) {
        const promoted = queueRef.current.shift()!;
        next.push(promoted);
        scheduleDismissRef.current(promoted.id, promoted.duration);
      }

      commitVisible(next);
    },
    [cap, clearTimer, commitVisible],
  );

  const scheduleDismiss = useCallback(
    (id: string, duration: number) => {
      clearTimer(id);
      if (duration <= 0) return;
      const timer = setTimeout(() => dismiss(id), duration);
      timers.current.set(id, timer);
    },
    [clearTimer, dismiss],
  );

  scheduleDismissRef.current = scheduleDismiss;

  const show = useCallback(
    (options: ToastOptions) => {
      const variant = options.variant ?? "info";
      const { description, title } = options;
      const duration = options.duration ?? DEFAULT_TOAST_DURATION;
      const key = toastKey(variant, description, title);
      const now = Date.now();

      // 1. Collapse into an identical toast that is still visible: bump its
      //    count and restart its timer instead of stacking a new one.
      const existingVisible = toastsRef.current.find((toast) => keyOf(toast) === key);
      if (existingVisible) {
        recentMessages.current.set(key, now);
        commitVisible(
          toastsRef.current.map((toast) =>
            toast.id === existingVisible.id ? { ...toast, count: toast.count + 1 } : toast,
          ),
        );
        scheduleDismiss(existingVisible.id, duration);
        return "";
      }

      // 2. Collapse into an identical toast waiting in the queue.
      const existingQueued = queueRef.current.find((toast) => keyOf(toast) === key);
      if (existingQueued) {
        recentMessages.current.set(key, now);
        existingQueued.count += 1;
        return "";
      }

      // 3. Drop identical messages fired again within the dedup window.
      const lastSeen = recentMessages.current.get(key);
      if (lastSeen !== undefined && now - lastSeen < dedupWindowMs) {
        return "";
      }
      recentMessages.current.set(key, now);

      if (recentMessages.current.size > MAX_DEDUP_ENTRIES) {
        for (const [msg, ts] of recentMessages.current) {
          if (now - ts >= dedupWindowMs) recentMessages.current.delete(msg);
        }
      }

      const id = generateId();
      const toast: ToastItem = {
        id,
        title,
        description,
        variant,
        duration,
        action: options.action,
        count: 1,
      };

      // 4. Cap visible toasts; overflow waits in the queue until a slot frees.
      if (toastsRef.current.length >= cap) {
        queueRef.current.push(toast);
        return id;
      }

      commitVisible([...toastsRef.current, toast]);
      scheduleDismiss(id, duration);
      return id;
    },
    [cap, dedupWindowMs, commitVisible, scheduleDismiss],
  );

  const pause = useCallback((id: string) => clearTimer(id), [clearTimer]);
  const resume = useCallback(
    (id: string) => {
      const toast = toastsRef.current.find((t) => t.id === id);
      if (toast) scheduleDismiss(id, toast.duration);
    },
    [scheduleDismiss],
  );

  const success = useCallback<ToastContextValue["success"]>(
    (description, options) => show({ ...options, description, variant: "success" }),
    [show],
  );
  const error = useCallback<ToastContextValue["error"]>(
    (description, options) => show({ ...options, description, variant: "error" }),
    [show],
  );
  const info = useCallback<ToastContextValue["info"]>(
    (description, options) => show({ ...options, description, variant: "info" }),
    [show],
  );

  const value = useMemo<ToastContextValue>(
    () => ({ toasts, show, dismiss, success, error, info }),
    [toasts, show, dismiss, success, error, info],
  );

  return (
    <ToastContext.Provider value={value}>
      {children}
      <ToastViewport toasts={toasts} onDismiss={dismiss} onPause={pause} onResume={resume} />
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const context = useContext(ToastContext);
  if (!context) {
    throw new Error("useToast must be used within a ToastProvider");
  }
  return context;
}
