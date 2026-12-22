import { renderHook, act } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { useLiveOdds, normalizeOddsUpdate } from "../useLiveOdds";

type SocketHandler = (...args: unknown[]) => void;

const mockSocketInstances: Array<{
  handlers: Record<string, SocketHandler>;
  on: ReturnType<typeof vi.fn>;
  emit: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
  trigger: (event: string, ...args: unknown[]) => void;
}> = [];

vi.mock("socket.io-client", () => ({
  io: vi.fn(() => {
    const handlers: Record<string, SocketHandler> = {};
    const instance = {
      handlers,
      on: vi.fn((event: string, cb: SocketHandler) => {
        handlers[event] = cb;
      }),
      emit: vi.fn(),
      disconnect: vi.fn(),
      trigger: (event: string, ...args: unknown[]) => {
        handlers[event]?.(...args);
      },
    };
    mockSocketInstances.push(instance);
    return instance;
  }),
}));

vi.mock("@/context/WalletContext", () => ({
  useWallet: () => ({ token: "test-token" }),
}));

vi.mock("@/lib/env", () => ({
  env: { API_URL: "http://localhost:4000" },
}));

describe("useLiveOdds reconnect indicator", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mockSocketInstances.length = 0;
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => ({
        marketId: "market-1",
        yesOdds: 0.6,
        noOdds: 0.4,
        updatedAt: Date.now(),
      }),
    } as Response);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("TEST 1: dropped live-odds stream changes status to reconnecting after initial connection", () => {
    const { result } = renderHook(() => useLiveOdds("market-1"));

    // Initial connection
    act(() => {
      mockSocketInstances[0].trigger("connect");
    });

    expect(result.current.status).toBe("connected");

    // Connection drops
    act(() => {
      mockSocketInstances[0].trigger("disconnect");
    });

    // Should show reconnecting, not just disconnected
    expect(result.current.status).toBe("disconnected");
    expect(result.current.error).toBe("Live odds connection lost");

    // After backoff, should use reconnecting state
    act(() => {
      vi.advanceTimersByTime(500);
    });

    expect(mockSocketInstances.length).toBe(2);
    expect(result.current.status).toBe("reconnecting");
  });

  it("TEST 2: previously received odds are marked stale when connection is lost", () => {
    const { result } = renderHook(() => useLiveOdds("market-1"));

    // Connect and receive odds
    act(() => {
      mockSocketInstances[0].trigger("connect");
      mockSocketInstances[0].trigger("odds:update", {
        marketId: "market-1",
        yesOdds: 0.65,
        noOdds: 0.35,
        updatedAt: Date.now(),
      });
    });

    // Wait for debounced update
    act(() => {
      vi.advanceTimersByTime(200);
    });

    expect(result.current.odds).not.toBeNull();
    expect(result.current.isStale).toBe(false);

    // Connection drops
    act(() => {
      mockSocketInstances[0].trigger("disconnect");
    });

    // Odds should be marked stale immediately
    expect(result.current.isStale).toBe(true);
    expect(result.current.odds).not.toBeNull(); // Odds still available
  });

  it("TEST 3: reconnecting indicator visible after unexpected disconnection", () => {
    const { result } = renderHook(() => useLiveOdds("market-1"));

    // Initial connection
    act(() => {
      mockSocketInstances[0].trigger("connect");
    });

    expect(result.current.status).toBe("connected");

    // Unexpected disconnection
    act(() => {
      mockSocketInstances[0].trigger("disconnect");
      vi.advanceTimersByTime(500);
    });

    // Status should be reconnecting
    expect(result.current.status).toBe("reconnecting");
  });

  it("TEST 4: successful reconnection without fresh odds does not clear stale status", () => {
    const { result } = renderHook(() => useLiveOdds("market-1"));

    // Initial connection and data
    act(() => {
      mockSocketInstances[0].trigger("connect");
      mockSocketInstances[0].trigger("odds:update", {
        marketId: "market-1",
        yesOdds: 0.5,
        noOdds: 0.5,
        updatedAt: Date.now(),
      });
    });

    // Wait for debounced update
    act(() => {
      vi.advanceTimersByTime(200);
    });

    expect(result.current.isStale).toBe(false);

    // Disconnect
    act(() => {
      mockSocketInstances[0].trigger("disconnect");
    });

    expect(result.current.isStale).toBe(true);

    // Reconnect
    act(() => {
      vi.advanceTimersByTime(500);
      mockSocketInstances[1].trigger("connect");
    });

    // Stale should still be true - no fresh data received yet
    // Note: isStale remains true because we had data before (lastUpdatedAt is set)
    // and reconnecting doesn't automatically clear it
    expect(result.current.status).toBe("connected");
    expect(result.current.isStale).toBe(true);
  });

  it("TEST 5: receiving valid fresh odds clears reconnecting indicator", () => {
    const { result } = renderHook(() => useLiveOdds("market-1"));

    // Initial connection
    act(() => {
      mockSocketInstances[0].trigger("connect");
      mockSocketInstances[0].trigger("odds:update", {
        marketId: "market-1",
        yesOdds: 0.5,
        noOdds: 0.5,
        updatedAt: Date.now(),
      });
    });

    // Disconnect and reconnect
    act(() => {
      mockSocketInstances[0].trigger("disconnect");
      vi.advanceTimersByTime(500);
    });

    expect(result.current.status).toBe("reconnecting");

    // Reconnect successfully
    act(() => {
      mockSocketInstances[1].trigger("connect");
    });

    expect(result.current.status).toBe("connected");

    // Receive fresh odds
    act(() => {
      mockSocketInstances[1].trigger("odds:update", {
        marketId: "market-1",
        yesOdds: 0.55,
        noOdds: 0.45,
        updatedAt: Date.now(),
      });
    });

    // Wait for debounced update
    act(() => {
      vi.advanceTimersByTime(200);
    });

    // Status should be connected and not stale
    expect(result.current.status).toBe("connected");
    expect(result.current.isStale).toBe(false);
  });

  it("TEST 6: receiving fresh odds changes isStale to false", () => {
    const { result } = renderHook(() => useLiveOdds("market-1"));

    // Initial connection
    act(() => {
      mockSocketInstances[0].trigger("connect");
    });

    // Disconnect (makes stale)
    act(() => {
      mockSocketInstances[0].trigger("disconnect");
    });

    expect(result.current.isStale).toBe(true);

    // Reconnect and receive fresh data
    act(() => {
      vi.advanceTimersByTime(500);
      mockSocketInstances[1].trigger("connect");
      mockSocketInstances[1].trigger("odds:update", {
        marketId: "market-1",
        yesOdds: 0.7,
        noOdds: 0.3,
        updatedAt: Date.now(),
      });
    });

    // Wait for debounced update
    act(() => {
      vi.advanceTimersByTime(200);
    });

    expect(result.current.isStale).toBe(false);
  });

  it("TEST 7: existing odds remain available during disconnection while marked as stale", () => {
    const { result } = renderHook(() => useLiveOdds("market-1"));

    // Connect and receive odds
    act(() => {
      mockSocketInstances[0].trigger("connect");
      mockSocketInstances[0].trigger("odds:update", {
        marketId: "market-1",
        yesOdds: 0.6,
        noOdds: 0.4,
        updatedAt: Date.now(),
      });
    });

    // Wait for debounced update
    act(() => {
      vi.advanceTimersByTime(200);
    });

    const originalOdds = result.current.odds;
    expect(originalOdds).not.toBeNull();
    expect(result.current.isStale).toBe(false);

    // Disconnect
    act(() => {
      mockSocketInstances[0].trigger("disconnect");
    });

    // Odds should still be available but marked stale
    expect(result.current.odds).toBe(originalOdds);
    expect(result.current.isStale).toBe(true);
    expect(result.current.odds?.yesOdds).toBe(0.6);
  });

  it("TEST 8: initial connection uses connecting state, not reconnecting", () => {
    const { result } = renderHook(() => useLiveOdds("market-1"));

    // Should start with connecting
    expect(result.current.status).toBe("connecting");

    act(() => {
      mockSocketInstances[0].trigger("connect");
    });

    expect(result.current.status).toBe("connected");
  });

  it("TEST 9: intentional cleanup does not trigger reconnection", () => {
    const { result, unmount } = renderHook(() => useLiveOdds("market-1"));

    act(() => {
      mockSocketInstances[0].trigger("connect");
    });

    expect(result.current.status).toBe("connected");
    const socketCount = mockSocketInstances.length;

    // Unmount (intentional cleanup)
    unmount();

    // Advance timers - should not create new connection
    act(() => {
      vi.advanceTimersByTime(10000);
    });

    expect(mockSocketInstances.length).toBe(socketCount);
  });

  it("TEST 10: multiple disconnection events do not create duplicate connections", () => {
    const { result } = renderHook(() => useLiveOdds("market-1"));

    act(() => {
      mockSocketInstances[0].trigger("connect");
    });

    // Multiple rapid disconnections
    act(() => {
      mockSocketInstances[0].trigger("disconnect");
      mockSocketInstances[0].trigger("disconnect");
      mockSocketInstances[0].trigger("disconnect");
    });

    expect(mockSocketInstances.length).toBe(1);

    // Only one reconnection attempt after backoff
    act(() => {
      vi.advanceTimersByTime(500);
    });

    expect(mockSocketInstances.length).toBe(2);
  });

  it("TEST 11: timers and listeners are cleaned up on unmount", () => {
    const { unmount } = renderHook(() => useLiveOdds("market-1"));

    act(() => {
      mockSocketInstances[0].trigger("connect");
    });

    const socket = mockSocketInstances[0];

    // Unmount
    unmount();

    // Verify disconnect was called
    expect(socket.disconnect).toHaveBeenCalled();

    // Advancing timers should not trigger any new connections
    const countBefore = mockSocketInstances.length;
    act(() => {
      vi.advanceTimersByTime(60000);
    });
    expect(mockSocketInstances.length).toBe(countBefore);
  });

  it("TEST 12: invalid incoming data does not mark odds as fresh", () => {
    const { result } = renderHook(() => useLiveOdds("market-1"));

    act(() => {
      mockSocketInstances[0].trigger("connect");
    });

    // Disconnect (makes stale)
    act(() => {
      mockSocketInstances[0].trigger("disconnect");
      vi.advanceTimersByTime(500);
      mockSocketInstances[1].trigger("connect");
    });

    expect(result.current.isStale).toBe(true);

    // Receive invalid data
    act(() => {
      mockSocketInstances[1].trigger("odds:update", {
        marketId: "market-1",
        yesOdds: NaN,
        noOdds: undefined,
        updatedAt: null,
      });
    });

    // Wait for debounced update
    act(() => {
      vi.advanceTimersByTime(200);
    });

    // Should still be stale since data was invalid
    expect(result.current.isStale).toBe(true);
  });

  it("TEST 13: previously scheduled callbacks cannot overwrite newer connection state", async () => {
    const { result } = renderHook(() => useLiveOdds("market-1"));

    // Connect first time
    act(() => {
      mockSocketInstances[0].trigger("connect");
    });

    expect(result.current.status).toBe("connected");

    // Disconnect and schedule reconnect
    act(() => {
      mockSocketInstances[0].trigger("disconnect");
    });

    // Manually retry (creates new connection immediately)
    act(() => {
      result.current.retry();
    });

    expect(mockSocketInstances.length).toBe(2);

    // New connection succeeds
    act(() => {
      mockSocketInstances[1].trigger("connect");
    });

    expect(result.current.status).toBe("connected");

    // Old timer fires (should not affect state)
    act(() => {
      vi.advanceTimersByTime(1000);
    });

    // Should still be connected, not create duplicate socket
    expect(result.current.status).toBe("connected");
    expect(mockSocketInstances.length).toBe(2);
  });

  it("TEST 14: existing successful live-odds updates continue working", () => {
    const { result } = renderHook(() => useLiveOdds("market-1"));

    act(() => {
      mockSocketInstances[0].trigger("connect");
    });

    expect(result.current.status).toBe("connected");

    // Receive updates
    act(() => {
      mockSocketInstances[0].trigger("odds:update", {
        marketId: "market-1",
        yesOdds: 0.6,
        noOdds: 0.4,
        updatedAt: Date.now(),
      });
    });

    // Wait for debounced update
    act(() => {
      vi.advanceTimersByTime(200);
    });

    expect(result.current.odds?.yesOdds).toBe(0.6);
    expect(result.current.odds?.noOdds).toBe(0.4);
    expect(result.current.isStale).toBe(false);

    // Another update
    act(() => {
      mockSocketInstances[0].trigger("odds:update", {
        marketId: "market-1",
        yesOdds: 0.65,
        noOdds: 0.35,
        updatedAt: Date.now(),
      });
    });

    // Wait for debounced update
    act(() => {
      vi.advanceTimersByTime(200);
    });

    expect(result.current.odds?.yesOdds).toBe(0.65);
    expect(result.current.odds?.noOdds).toBe(0.35);
    expect(result.current.status).toBe("connected");
  });

  it("distinguishes connecting from reconnecting state", () => {
    const { result } = renderHook(() => useLiveOdds("market-1"));

    // Initial state should be connecting
    expect(result.current.status).toBe("connecting");

    // Connect successfully
    act(() => {
      mockSocketInstances[0].trigger("connect");
    });

    expect(result.current.status).toBe("connected");

    // Disconnect
    act(() => {
      mockSocketInstances[0].trigger("disconnect");
      vi.advanceTimersByTime(500);
    });

    // Now should be reconnecting (not connecting)
    expect(result.current.status).toBe("reconnecting");
  });

  it("reconnecting state persists until connection succeeds", () => {
    const { result } = renderHook(() => useLiveOdds("market-1"));

    // Initial connection
    act(() => {
      mockSocketInstances[0].trigger("connect");
    });

    // Disconnect and start reconnecting
    act(() => {
      mockSocketInstances[0].trigger("disconnect");
      vi.advanceTimersByTime(500);
    });

    expect(result.current.status).toBe("reconnecting");

    // Stay in reconnecting until connect event
    act(() => {
      vi.advanceTimersByTime(1000);
    });

    expect(result.current.status).toBe("reconnecting");

    // Finally connect
    act(() => {
      mockSocketInstances[1].trigger("connect");
    });

    expect(result.current.status).toBe("connected");
  });
});
