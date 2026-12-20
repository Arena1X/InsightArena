import { renderHook, act } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, it, expect, beforeEach, vi } from "vitest";
import { useToast } from "@/hooks/useToast";
import { submitPredictionBatch, type BatchPredictionResponse } from "@/lib/api";
import { ToastProvider } from "../ToastContext";
import {
  DEFAULT_MAX_SLIP_ITEMS,
  PredictionSlipProvider,
  usePredictionSlip,
} from "../PredictionSlipContext";

vi.mock("@/lib/api", () => ({ submitPredictionBatch: vi.fn() }));

const wallet = vi.hoisted(() => ({ token: "test-token" as string | null }));
vi.mock("../WalletContext", () => ({ useWallet: () => wallet }));

const mockSubmit = vi.mocked(submitPredictionBatch);

function makeItem(id: number) {
  return {
    marketId: `market-${id}`,
    marketTitle: `Market ${id}`,
    category: "Sports",
    outcome: "Yes",
    odds: 2.0,
  };
}

describe("PredictionSlipContext", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("prevents adding beyond the default cap with a clear message", () => {
    const wrapper = ({ children }: { children: ReactNode }) => (
      <PredictionSlipProvider>{children}</PredictionSlipProvider>
    );
    const { result } = renderHook(() => usePredictionSlip(), { wrapper });

    expect(result.current.maxItems).toBe(DEFAULT_MAX_SLIP_ITEMS);

    act(() => {
      for (let i = 0; i < DEFAULT_MAX_SLIP_ITEMS; i += 1) {
        expect(result.current.addItem(makeItem(i))).toBe(true);
      }
    });

    expect(result.current.itemCount).toBe(DEFAULT_MAX_SLIP_ITEMS);
    expect(result.current.slipError).toBeNull();

    let added = true;
    act(() => {
      added = result.current.addItem(makeItem(DEFAULT_MAX_SLIP_ITEMS));
    });

    expect(added).toBe(false);
    expect(result.current.itemCount).toBe(DEFAULT_MAX_SLIP_ITEMS);
    expect(result.current.slipError).toContain(`${DEFAULT_MAX_SLIP_ITEMS}`);
  });

  it("allows adding again after removing an item", () => {
    const wrapper = ({ children }: { children: ReactNode }) => (
      <PredictionSlipProvider maxItems={2}>{children}</PredictionSlipProvider>
    );
    const { result } = renderHook(() => usePredictionSlip(), { wrapper });

    act(() => {
      result.current.addItem(makeItem(1));
      result.current.addItem(makeItem(2));
    });

    act(() => {
      expect(result.current.addItem(makeItem(3))).toBe(false);
    });
    expect(result.current.slipError).not.toBeNull();

    act(() => {
      result.current.removeItem("market-1");
    });
    expect(result.current.itemCount).toBe(1);
    expect(result.current.slipError).toBeNull();

    act(() => {
      expect(result.current.addItem(makeItem(3))).toBe(true);
    });
    expect(result.current.itemCount).toBe(2);
    expect(result.current.items.map((i) => i.marketId)).toEqual([
      "market-2",
      "market-3",
    ]);
  });

  it("supports a configurable cap and still allows updating existing items at the cap", () => {
    const wrapper = ({ children }: { children: ReactNode }) => (
      <PredictionSlipProvider maxItems={3}>{children}</PredictionSlipProvider>
    );
    const { result } = renderHook(() => usePredictionSlip(), { wrapper });

    expect(result.current.maxItems).toBe(3);

    act(() => {
      result.current.addItem(makeItem(1));
      result.current.addItem(makeItem(2));
      result.current.addItem(makeItem(3));
    });

    // Updating an existing market when at cap succeeds
    act(() => {
      expect(
        result.current.addItem({ ...makeItem(2), outcome: "No", odds: 1.5 }),
      ).toBe(true);
    });
    expect(result.current.itemCount).toBe(3);
    expect(result.current.items.find((i) => i.marketId === "market-2")?.outcome).toBe("No");

    // Adding a 4th distinct market is rejected
    act(() => {
      expect(result.current.addItem(makeItem(4))).toBe(false);
    });
    expect(result.current.itemCount).toBe(3);
    expect(result.current.slipError).toContain("3");
  });
});

describe("PredictionSlipContext submission", () => {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <ToastProvider>
      <PredictionSlipProvider>{children}</PredictionSlipProvider>
    </ToastProvider>
  );

  function setup(...ids: number[]) {
    const { result } = renderHook(
      () => ({ slip: usePredictionSlip(), toast: useToast() }),
      { wrapper },
    );
    act(() => ids.forEach((id) => result.current.slip.addItem(makeItem(id))));
    return result;
  }

  /** Builds a response from one error (or null for success) per item. */
  function respond(...errors: (string | null)[]): BatchPredictionResponse {
    const failed = errors.filter(Boolean).length;
    return {
      results: errors.map((error, index) => ({
        index,
        market_id: `market-${index + 1}`,
        status: error ? "rejected" : "fulfilled",
        ...(error ? { error } : {}),
      })),
      succeeded: errors.length - failed,
      failed,
      atomic: false,
    };
  }

  function deferResponse() {
    let resolve!: (response: BatchPredictionResponse) => void;
    mockSubmit.mockReturnValueOnce(
      new Promise((res) => {
        resolve = res;
      }),
    );
    return (response: BatchPredictionResponse) => resolve(response);
  }

  beforeEach(() => {
    localStorage.clear();
    mockSubmit.mockReset();
    wallet.token = "test-token";
  });

  it("updates the slip immediately on submit and reconciles on response", async () => {
    const resolve = deferResponse();
    const result = setup(1);

    let submission!: Promise<unknown>;
    act(() => {
      submission = result.current.slip.submitSlip();
    });

    expect(result.current.slip.items).toEqual([]);
    expect(result.current.slip.isSubmitting).toBe(true);
    expect(result.current.slip.submissions).toEqual([
      expect.objectContaining({ status: "pending" }),
    ]);

    await act(async () => {
      resolve(respond(null));
      await submission;
    });

    expect(result.current.slip.isSubmitting).toBe(false);
    expect(result.current.slip.items).toEqual([]);
    expect(result.current.slip.submissions[0].status).toBe("confirmed");
  });

  it("rolls back and shows an error toast when the server errors", async () => {
    mockSubmit.mockRejectedValueOnce(new Error("Server unavailable"));
    const result = setup(1);
    act(() => result.current.slip.updateAmount("market-1", 42));

    await act(async () => {
      await result.current.slip.submitSlip();
    });

    expect(result.current.slip.items).toEqual([{ ...makeItem(1), amount: 42 }]);
    expect(result.current.slip.submissions[0]).toMatchObject({
      status: "failed",
      error: "Server unavailable",
    });
    expect(result.current.toast.toasts).toEqual([
      expect.objectContaining({
        variant: "error",
        description: expect.stringContaining("Server unavailable"),
      }),
    ]);
  });

  it("reuses the idempotency keys when an unresolved batch is resubmitted", async () => {
    mockSubmit.mockRejectedValueOnce(new Error("Network error"));
    mockSubmit.mockResolvedValueOnce(respond(null));
    const result = setup(1);

    await act(async () => {
      await result.current.slip.submitSlip();
    });
    await act(async () => {
      await result.current.slip.submitSlip();
    });

    expect(mockSubmit).toHaveBeenCalledTimes(2);
    expect(mockSubmit.mock.calls[1][0]).toEqual(mockSubmit.mock.calls[0][0]);
  });

  it("prevents double submission while pending", async () => {
    const resolve = deferResponse();
    const result = setup(1);

    let submission!: Promise<unknown>;
    act(() => {
      submission = result.current.slip.submitSlip();
      void result.current.slip.submitSlip();
    });

    // Neither the same market nor a newly added one can be sent yet.
    act(() => {
      expect(result.current.slip.addItem(makeItem(1))).toBe(false);
      expect(result.current.slip.addItem(makeItem(2))).toBe(true);
    });
    await act(async () => {
      expect(await result.current.slip.submitSlip()).toEqual([]);
    });
    expect(mockSubmit).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolve(respond(null));
      await submission;
    });
    expect(result.current.slip.items.map((item) => item.marketId)).toEqual([
      "market-2",
    ]);
  });

  it("keeps the slip untouched when no wallet is connected", async () => {
    wallet.token = null;
    const result = setup(1);

    await act(async () => {
      await result.current.slip.submitSlip();
    });

    expect(mockSubmit).not.toHaveBeenCalled();
    expect(result.current.slip.itemCount).toBe(1);
    expect(result.current.toast.toasts[0].variant).toBe("error");
  });

  it("holds multiple markets and submits them in one non-atomic batch", async () => {
    mockSubmit.mockResolvedValueOnce(respond(null, null));
    const result = setup(1, 2);
    expect(result.current.slip.itemCount).toBe(2);

    await act(async () => {
      await result.current.slip.submitSlip();
    });

    expect(mockSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        atomic: false,
        predictions: [
          expect.objectContaining({
            market_id: "market-1",
            chosen_outcome: "Yes",
            stake_amount_stroops: "100000000",
          }),
          expect.objectContaining({ market_id: "market-2" }),
        ],
      }),
      { headers: { Authorization: "Bearer test-token" } },
    );
  });

  it("reports per-item outcomes without a failed item blocking the others", async () => {
    mockSubmit.mockResolvedValueOnce(respond(null, "Market is closed", null));
    const result = setup(1, 2, 3);

    await act(async () => {
      await result.current.slip.submitSlip();
    });

    expect(
      result.current.slip.submissions.map(({ item, status, error }) => [
        item.marketId,
        status,
        error,
      ]),
    ).toEqual([
      ["market-1", "confirmed", undefined],
      ["market-2", "failed", "Market is closed"],
      ["market-3", "confirmed", undefined],
    ]);
    expect(result.current.slip.items.map((item) => item.marketId)).toEqual([
      "market-2",
    ]);
    expect(result.current.toast.toasts[0].description).toContain(
      "1 of 3 predictions failed",
    );
  });
});
