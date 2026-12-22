import { useEffect, useState, useCallback, useRef } from "react";
import { useWallet } from "@/context/WalletContext";
import { apiClient, ApiError } from "@/lib/api";
import { useToast } from "./useToast";
import { useTransactionTracker } from "./useTransactionTracker";

export interface WalletBalance {
    address: string;
    balance: number;
    displayCurrency: string;
}

interface UseWalletBalanceReturn {
    balance: WalletBalance | null;
    loading: boolean;
    error: string | null;
    refetch: () => Promise<void>;
    isRefreshing: boolean; // New: indicates background refresh in progress
}

const REFRESH_INTERVAL = 30000; // 30 seconds
const API_TIMEOUT = 5000;
const TX_DEBOUNCE_MS = 500;
export const WALLET_TX_CONFIRMED_EVENT = "wallet:tx-confirmed";

export function useWalletBalance(): UseWalletBalanceReturn {
    const { address, isAuthenticated } = useWallet();
    const toast = useToast();
    const { transactions } = useTransactionTracker();
    const [balance, setBalance] = useState<WalletBalance | null>(null);
    const [loading, setLoading] = useState(false);
    const [isRefreshing, setIsRefreshing] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const previousAddressRef = useRef<string | null>(null);
    const previousConfirmedCountRef = useRef(0);
    const balanceRef = useRef<WalletBalance | null>(null);
    const toastRef = useRef(toast);
    const inFlightRef = useRef<Promise<void> | null>(null);
    const lastFetchAtRef = useRef<number>(0);
    const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    balanceRef.current = balance;
    toastRef.current = toast;

    const fetchBalance = useCallback(async (isBackgroundRefresh = false): Promise<void> => {
        if (!address || !isAuthenticated) {
            setBalance(null);
            setError(null);
            return;
        }

        // Avoid redundant concurrent fetches
        if (inFlightRef.current) {
            return inFlightRef.current;
        }

        const run = (async () => {
            // Use isRefreshing for background updates, loading for initial fetch
            if (isBackgroundRefresh) {
                setIsRefreshing(true);
            } else {
                setLoading(true);
            }
            setError(null);

            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), API_TIMEOUT);

            try {
                const data = await apiClient.get<WalletBalance>(
                    `/wallet/${address}/balance`,
                    { signal: controller.signal }
                );
                setBalance(data);
                lastFetchAtRef.current = Date.now();
            } catch (err) {
                const errorMessage = err instanceof ApiError
                    ? err.message
                    : "Failed to load wallet balance";

                setError(errorMessage);
                // Only show error toast if it's not a network timeout on initial load
                // and not during a background refresh
                if (balanceRef.current !== null && !isBackgroundRefresh && !(err instanceof Error && err.message.includes("aborted"))) {
                    toastRef.current.error(errorMessage);
                }
            } finally {
                clearTimeout(timeoutId);
                inFlightRef.current = null;
                if (isBackgroundRefresh) {
                    setIsRefreshing(false);
                } else {
                    setLoading(false);
                }
            }
        })();

        inFlightRef.current = run;
        return run;
    }, [address, isAuthenticated]);

    const triggerDebouncedRefresh = useCallback(() => {
        if (!address || !isAuthenticated) return;

        if (debounceTimerRef.current) {
            clearTimeout(debounceTimerRef.current);
            debounceTimerRef.current = null;
        }

        const elapsed = Date.now() - lastFetchAtRef.current;
        if (elapsed >= TX_DEBOUNCE_MS && !inFlightRef.current) {
            void fetchBalance(true);
        } else {
            const delay = Math.max(TX_DEBOUNCE_MS - elapsed, TX_DEBOUNCE_MS);
            debounceTimerRef.current = setTimeout(() => {
                debounceTimerRef.current = null;
                void fetchBalance(true);
            }, delay);
        }
    }, [address, isAuthenticated, fetchBalance]);

    // Clean up pending debounce timer on unmount or auth change
    useEffect(() => {
        return () => {
            if (debounceTimerRef.current) {
                clearTimeout(debounceTimerRef.current);
                debounceTimerRef.current = null;
            }
        };
    }, [address, isAuthenticated]);

    // Reset balance when address changes (account switch detection)
    useEffect(() => {
        if (previousAddressRef.current !== address) {
            if (previousAddressRef.current !== null && address !== null) {
                // Address changed - clear old balance immediately
                setBalance(null);
                setError(null);
            }
            previousAddressRef.current = address;
            previousConfirmedCountRef.current = 0;
        }
    }, [address]);

    // Listen for confirmed transactions from tracker and refresh balance (#1579, #2341)
    useEffect(() => {
        if (!isAuthenticated) return;

        const confirmedCount = transactions.filter(
            (tx) => tx.status === "confirmed"
        ).length;

        if (confirmedCount > previousConfirmedCountRef.current) {
            triggerDebouncedRefresh();
        }

        previousConfirmedCountRef.current = confirmedCount;
    }, [transactions, isAuthenticated, triggerDebouncedRefresh]);

    // Listen for global tx-confirmed window events (#2341)
    useEffect(() => {
        if (typeof window === "undefined" || !isAuthenticated) return;

        const handleTxConfirmed = () => {
            triggerDebouncedRefresh();
        };

        window.addEventListener(WALLET_TX_CONFIRMED_EVENT, handleTxConfirmed);
        return () => {
            window.removeEventListener(WALLET_TX_CONFIRMED_EVENT, handleTxConfirmed);
        };
    }, [isAuthenticated, triggerDebouncedRefresh]);

    // Initial fetch and interval refresh
    useEffect(() => {
        fetchBalance();
        const intervalId = setInterval(() => fetchBalance(true), REFRESH_INTERVAL);
        return () => clearInterval(intervalId);
    }, [fetchBalance]);

    return {
        balance,
        loading,
        error,
        refetch: () => fetchBalance(false),
        isRefreshing,
    };
}
