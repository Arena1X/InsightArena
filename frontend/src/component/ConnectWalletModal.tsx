"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { X, Check, AlertCircle, ExternalLink } from "lucide-react";
import { useModalA11y } from "@/hooks/useModalA11y";

type ModalStep = "idle" | "connecting" | "success" | "error";

type ErrorType =
  | "not_installed"
  | "locked"
  | "user_rejected"
  | "wrong_network"
  | "timeout"
  | "network_error"
  | "connection_failed";

const CONNECT_TIMEOUT_MS = 20_000;

class ConnectTimeoutError extends Error {
  constructor() {
    super("Connection timed out");
    this.name = "ConnectTimeoutError";
  }
}

/** Rejects with ConnectTimeoutError if `promise` hasn't settled within `ms`. */
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new ConnectTimeoutError()), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

const ERROR_TITLES: Record<ErrorType, string> = {
  not_installed: "Wallet Not Installed",
  locked: "Wallet Locked",
  user_rejected: "Connection Rejected",
  wrong_network: "Wrong Network",
  timeout: "Connection Timed Out",
  network_error: "Network Error",
  connection_failed: "Connection Failed",
};

const ERROR_GUIDANCE: Record<ErrorType, string> = {
  not_installed: "Install the wallet extension to continue, or switch to another wallet",
  locked: "Unlock your wallet extension and click retry",
  user_rejected: "Approve the connection prompt in your wallet extension, or switch to a different wallet",
  wrong_network: "Open your wallet extension and switch to the Stellar Public network",
  timeout: "Approve or dismiss any pending prompt in your wallet, then retry",
  network_error: "Verify your internet connection and retry, or switch to another wallet",
  connection_failed: "Check your wallet extension and retry, or switch to another wallet",
};

function categorizeWalletError(err: unknown): { type: ErrorType; message: string } {
  if (err instanceof ConnectTimeoutError) {
    return {
      type: "timeout",
      message: "The connection request took too long. Check your wallet extension for a pending prompt.",
    };
  }

  const rawMessage = err instanceof Error ? err.message : String(err);
  const msg = rawMessage.toLowerCase();

  if (
    msg.includes("cancel") ||
    msg.includes("reject") ||
    msg.includes("user closed") ||
    msg.includes("denied") ||
    msg.includes("declined")
  ) {
    return {
      type: "user_rejected",
      message: "You declined the connection request in your wallet.",
    };
  }

  if (msg.includes("not installed") || msg.includes("not available") || msg.includes("no extension")) {
    return {
      type: "not_installed",
      message: "Wallet extension is not installed",
    };
  }

  if (msg.includes("locked") || msg.includes("unlock")) {
    return {
      type: "locked",
      message: "Wallet is locked. Please unlock it and try again.",
    };
  }

  if (
    msg.includes("wrong network") ||
    msg.includes("testnet") ||
    msg.includes("public network") ||
    (msg.includes("switch") && msg.includes("network"))
  ) {
    return {
      type: "wrong_network",
      message: "Please switch to the Stellar Public network in your wallet",
    };
  }

  if (msg.includes("timed out") || msg.includes("timeout")) {
    return {
      type: "timeout",
      message: "The connection request took too long. Check your wallet extension for a pending prompt.",
    };
  }

  if (
    err instanceof TypeError ||
    msg.includes("network error") ||
    msg.includes("failed to fetch") ||
    msg.includes("fetch failed")
  ) {
    return {
      type: "network_error",
      message: "Network error. Please check your connection and try again.",
    };
  }

  return {
    type: "connection_failed",
    message: err instanceof Error && err.message ? err.message : "Connection failed. Please try again.",
  };
}

interface ConnectWalletModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: (address: string, walletId: string) => void;
}

interface WalletOption {
  id: string;
  name: string;
  icon: string;
  url: string;
  isAvailable: boolean;
}

export default function ConnectWalletModal({
  isOpen,
  onClose,
  onSuccess,
}: ConnectWalletModalProps) {
  const { containerRef, titleId } = useModalA11y({ isOpen, onClose });
  const [step, setStep] = useState<ModalStep>("idle");
  const [wallets, setWallets] = useState<WalletOption[]>([]);
  const [error, setError] = useState("");
  const [errorType, setErrorType] = useState<ErrorType | null>(null);
  const [connectedAddress, setConnectedAddress] = useState("");
  const [expandedFaq, setExpandedFaq] = useState(false);
  const [selectedWalletId, setSelectedWalletId] = useState<string | null>(null);
  const [walletsLoading, setWalletsLoading] = useState(false);
  const attemptIdRef = useRef(0);
  const redirectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearRedirectTimer = useCallback(() => {
    if (redirectTimerRef.current !== null) {
      clearTimeout(redirectTimerRef.current);
      redirectTimerRef.current = null;
    }
  }, []);

  const resetModal = useCallback(() => {
    attemptIdRef.current += 1;
    clearRedirectTimer();
    setStep("idle");
    setError("");
    setErrorType(null);
    setConnectedAddress("");
    setSelectedWalletId(null);
  }, [clearRedirectTimer]);

  // Reset modal state when closed so reopening never lands in a stuck state
  useEffect(() => {
    if (!isOpen) {
      resetModal();
    }
    return () => {
      clearRedirectTimer();
    };
  }, [isOpen, resetModal, clearRedirectTimer]);

  // Load kit and detect installed wallets (client-only)
  useEffect(() => {
    if (typeof window === "undefined" || !isOpen) return;

    let cancelled = false;
    setWalletsLoading(true);

    async function loadWallets() {
      try {
        const [
          { StellarWalletsKit },
          { Networks },
          { FreighterModule, FREIGHTER_ID },
          { xBullModule },
          { AlbedoModule },
        ] = await Promise.all([
          import("@creit-tech/stellar-wallets-kit/sdk"),
          import("@creit-tech/stellar-wallets-kit/types"),
          import("@creit-tech/stellar-wallets-kit/modules/freighter"),
          import("@creit-tech/stellar-wallets-kit/modules/xbull"),
          import("@creit-tech/stellar-wallets-kit/modules/albedo"),
        ]);

        StellarWalletsKit.init({
          network: Networks.PUBLIC,
          selectedWalletId: FREIGHTER_ID,
          modules: [new FreighterModule(), new xBullModule(), new AlbedoModule()],
        });

        const supported = await StellarWalletsKit.refreshSupportedWallets();
        if (cancelled) return;

        setWallets(
          supported.map((w) => ({
            id: w.id,
            name: w.name,
            icon: w.icon,
            url: w.url,
            isAvailable: w.isAvailable,
          })),
        );
      } catch (err) {
        console.error(err);
      } finally {
        if (!cancelled) {
          setWalletsLoading(false);
        }
      }
    }

    loadWallets();
    return () => {
      cancelled = true;
    };
  }, [isOpen]);

  const handleClose = () => {
    resetModal();
    onClose();
  };

  const handleWalletSelect = async (walletId: string) => {
    attemptIdRef.current += 1;
    const currentAttemptId = attemptIdRef.current;
    clearRedirectTimer();

    setStep("connecting");
    setSelectedWalletId(walletId);
    setError("");
    setErrorType(null);

    try {
      const { StellarWalletsKit } =
        await import("@creit-tech/stellar-wallets-kit/sdk");

      if (attemptIdRef.current !== currentAttemptId) return;

      StellarWalletsKit.setWallet(walletId);
      const { address } = await withTimeout(
        StellarWalletsKit.fetchAddress(),
        CONNECT_TIMEOUT_MS,
      );

      if (attemptIdRef.current !== currentAttemptId) return;

      if (!address) {
        throw new Error("No wallet address was returned. Please try again.");
      }

      setConnectedAddress(address);
      setStep("success");

      // Let WalletContext handle the redirect via onSuccess
      redirectTimerRef.current = setTimeout(() => {
        if (attemptIdRef.current !== currentAttemptId) return;
        onSuccess(address, walletId);
      }, 1200);
    } catch (err: unknown) {
      if (attemptIdRef.current !== currentAttemptId) return;

      const categorized = categorizeWalletError(err);
      setErrorType(categorized.type);
      setError(categorized.message);
      setStep("error");
    }
  };

  const handleRetry = () => {
    if (selectedWalletId) {
      handleWalletSelect(selectedWalletId);
    } else {
      resetModal();
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm">
      <div
        ref={containerRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="relative w-full max-w-[480px] mx-4 rounded-2xl border border-white/10 bg-[#111726] p-8"
      >
        {step !== "success" && (
          <button
            onClick={handleClose}
            aria-label="Close modal"
            className="absolute top-6 right-6 inline-flex h-8 w-8 items-center justify-center rounded-lg text-white/60 hover:bg-white/5 hover:text-white transition"
          >
            <X className="h-5 w-5" />
          </button>
        )}

        {/* Wallet selection */}
        {step === "idle" && (
          <div className="space-y-6">
            <div>
              <h2 id={titleId} className="text-2xl font-semibold text-white">
                Connect Your Wallet
              </h2>
              <p className="mt-2 text-sm text-[#9aa4bc]">
                Connect your Stellar wallet to start predicting
              </p>
            </div>

            <div className="space-y-3">
              {walletsLoading && wallets.length === 0
                ? Array.from({ length: 3 }).map((_, i) => (
                  <div
                    key={i}
                    className="h-[60px] w-full animate-pulse rounded-xl border border-white/5 bg-[#0a0f1a]"
                  />
                ))
                : wallets.length === 0
                  ? (
                    <div className="rounded-xl border border-white/10 bg-[#0a0f1a] px-4 py-5 text-center text-sm text-[#9aa4bc]">
                      No supported wallets were detected. Refresh the page or install Freighter to continue.
                    </div>
                  )
                  : wallets.map((wallet) => (
                  <button
                    key={wallet.id}
                    onClick={() =>
                      wallet.isAvailable && handleWalletSelect(wallet.id)
                    }
                    disabled={!wallet.isAvailable}
                    className={`w-full rounded-xl border px-4 py-4 text-left transition ${wallet.isAvailable
                      ? "border-white/10 bg-[#0f172a] hover:border-[#4FD1C5]/40 hover:bg-[#0f172a]"
                      : "border-white/5 bg-[#0a0f1a] cursor-not-allowed opacity-50"
                      }`}
                  >
                    <div className="flex items-center gap-3">
                      {wallet.icon && (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={wallet.icon}
                          alt={wallet.name}
                          className="h-8 w-8 rounded-lg object-contain"
                        />
                      )}
                      <span className="flex-1 font-medium text-white">
                        {wallet.name}
                      </span>
                      {!wallet.isAvailable && (
                        <a
                          href={wallet.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={(e) => e.stopPropagation()}
                          className="flex items-center gap-1 rounded-full bg-[#4FD1C5]/10 px-2 py-1 text-xs font-medium text-[#4FD1C5] hover:bg-[#4FD1C5]/20 transition"
                        >
                          Install <ExternalLink className="h-3 w-3" />
                        </a>
                      )}
                    </div>
                  </button>
                ))}
            </div>

            <div className="space-y-2">
              <button
                onClick={() => setExpandedFaq(!expandedFaq)}
                className="w-full rounded-xl border border-white/10 bg-[#0f172a] px-4 py-3 text-left text-sm font-medium text-white hover:border-[#4FD1C5]/40 transition"
              >
                What is a Stellar wallet?
              </button>
              {expandedFaq && (
                <div className="rounded-xl border border-white/10 bg-[#0a0f1a] px-4 py-3 text-sm text-[#9aa4bc]">
                  A Stellar wallet stores your account keys and lets you sign
                  transactions on the Stellar network. Freighter, xBull, and
                  Albedo are all browser-based options.
                </div>
              )}
            </div>
          </div>
        )}

        {/* Connecting */}
        {step === "connecting" && (
          <div className="space-y-6 text-center">
            <div className="flex justify-center">
              <div className="h-12 w-12 animate-spin rounded-full border-4 border-[#4FD1C5]/20 border-t-[#4FD1C5]" />
            </div>
            <div>
              <h3 className="text-lg font-semibold text-white">
                Connecting wallet...
              </h3>
              <p className="mt-2 text-sm text-[#9aa4bc]">
                Please approve the connection in your wallet extension
              </p>
            </div>
            <button
              onClick={handleClose}
              className="w-full rounded-xl border border-white/10 bg-[#0f172a] px-4 py-3 text-sm font-medium text-white hover:bg-white/5 transition"
            >
              Cancel
            </button>
          </div>
        )}

        {/* Success */}
        {step === "success" && (
          <div className="space-y-6 text-center">
            <div className="flex justify-center">
              <div className="flex h-16 w-16 items-center justify-center rounded-full bg-green-500/10">
                <Check className="h-8 w-8 text-green-400" />
              </div>
            </div>
            <div>
              <h3 className="text-lg font-semibold text-white">
                Wallet Connected!
              </h3>
              <p className="mt-2 text-sm text-[#4FD1C5] font-mono">
                {connectedAddress.slice(0, 6)}...{connectedAddress.slice(-4)}
              </p>
              <p className="mt-4 text-xs text-[#9aa4bc]">
                Redirecting to dashboard...
              </p>
            </div>
          </div>
        )}

        {/* Error */}
        {step === "error" && (
          <div className="space-y-6">
            <div className="text-center">
              <div className="flex justify-center mb-4">
                <div className="flex h-12 w-12 items-center justify-center rounded-full bg-red-500/10">
                  <AlertCircle className="h-6 w-6 text-red-400" />
                </div>
              </div>
              <h3 className="text-lg font-semibold text-white">
                {ERROR_TITLES[errorType ?? "connection_failed"]}
              </h3>
              <p className="mt-2 text-sm text-[#9aa4bc]">{error}</p>
              <p className="mt-3 text-xs text-[#4FD1C5]">
                {ERROR_GUIDANCE[errorType ?? "connection_failed"]}
              </p>
            </div>
            <div className="flex gap-3">
              {errorType === "not_installed" ? (
                <>
                  <button
                    onClick={resetModal}
                    className="flex-1 rounded-xl border border-white/10 bg-[#0f172a] px-4 py-3 text-sm font-medium text-white hover:bg-white/5 transition"
                  >
                    Switch Wallet
                  </button>
                  {selectedWalletId && (
                    <a
                      href={wallets.find(w => w.id === selectedWalletId)?.url || "https://www.freighter.app"}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex-1 rounded-xl bg-[#4FD1C5]/10 border border-[#4FD1C5]/40 px-4 py-3 text-center text-sm font-medium text-[#4FD1C5] hover:bg-[#4FD1C5]/20 transition"
                    >
                      Install Wallet
                    </a>
                  )}
                </>
              ) : (
                <>
                  <button
                    onClick={resetModal}
                    className="flex-1 rounded-xl border border-white/10 bg-[#0f172a] px-4 py-3 text-sm font-medium text-white hover:bg-white/5 transition"
                  >
                    Switch Wallet
                  </button>
                  <button
                    onClick={handleRetry}
                    className="flex-1 rounded-xl bg-[#4FD1C5]/10 border border-[#4FD1C5]/40 px-4 py-3 text-sm font-medium text-[#4FD1C5] hover:bg-[#4FD1C5]/20 transition"
                  >
                    Retry Connection
                  </button>
                </>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
