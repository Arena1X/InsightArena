/**
 * Tests for the markets list category filter chips.
 *
 * Covers:
 *  1. Selecting a chip filters the list.
 *  2. Multiple chips combine (a market in any selected category is shown).
 *  3. Clear resets the filter and the URL.
 */

import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import MarketsPage from "./page";

const { mockGetMarkets } = vi.hoisted(() => ({
  mockGetMarkets: vi.fn(
    async (_url: string, _options?: { signal?: AbortSignal }) =>
      [] as Array<{
        id: string;
        title: string;
        category: string;
        probability: number;
        totalStaked: number;
        closeAt: string;
        status: string;
      }>,
  ),
}));

let mockSearch = "";
const mockPush = vi.fn();
let mockIsLoadingMore = false;

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush, replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(mockSearch),
}));

const mockMarkets = [
  { id: "1", title: "Bitcoin above $100k?", category: "Crypto", probability: 0.6, totalStaked: 100, closeAt: "2099-01-01T00:00:00Z", status: "active" },
  { id: "2", title: "Champions League winner", category: "Sports", probability: 0.4, totalStaked: 50, closeAt: "2099-01-01T00:00:00Z", status: "active" },
  { id: "3", title: "Fed rate cut in March?", category: "Finance", probability: 0.3, totalStaked: 75, closeAt: "2099-01-01T00:00:00Z", status: "active" },
];

vi.mock("@/lib/api", () => ({
  apiClient: { get: mockGetMarkets },
  ApiError: class ApiError extends Error {},
  sortMarkets: <T,>(items: T[]) => items,
  isEndingSoon: () => false,
  MARKET_SORT_OPTIONS: [],
}));

vi.mock("@/context/FavoritesContext", () => ({
  useFavorites: () => ({
    favoriteIds: new Set<string>(),
    toggleFavorite: vi.fn(),
    isLoading: false,
  }),
}));

vi.mock("@/context/PredictionSlipContext", () => ({
  usePredictionSlip: () => ({ addItem: vi.fn(), openSlip: vi.fn() }),
}));

vi.mock("@/hooks/useInfiniteScroll", () => ({
  useInfiniteScroll: ({
    onLoadMore,
  }: {
    onLoadMore: () => Promise<number | void>;
  }) => ({
    observerTarget: { current: null },
    isLoading: mockIsLoadingMore,
    loadMore: () => {
      void onLoadMore();
    },
    announcement: "",
  }),
}));

vi.mock("@/component/MarketCard", () => ({
  default: ({ market }: { market: { title: string } }) => (
    <div data-testid="market-card">{market.title}</div>
  ),
}));

vi.mock("@/component/loading-route-skeletons", () => ({
  MarketsPageLoadingSkeleton: () => <div data-testid="markets-loading" />,
}));

function lastPushedCategory(): string | null {
  const lastCall = mockPush.mock.calls[mockPush.mock.calls.length - 1];
  const url = String(lastCall?.[0] ?? "");
  return new URLSearchParams(url.replace(/^\?/, "")).get("category");
}

function chip(name: string) {
  const group = screen.getByRole("group", { name: /filter by category/i });
  return within(group).getByRole("button", { name: new RegExp(`^${name}`) });
}

function visibleTitles() {
  return screen.getAllByTestId("market-card").map((card) => card.textContent);
}

describe("MarketsPage category chips", () => {
  beforeEach(() => {
    mockPush.mockClear();
    mockSearch = "";
    mockIsLoadingMore = false;
    mockGetMarkets.mockReset();
    mockGetMarkets.mockImplementation(async () => mockMarkets);
    sessionStorage.clear();
  });

  it("filters the list when a chip is selected", async () => {
    render(<MarketsPage />);
    await screen.findByText("Bitcoin above $100k?");
    expect(visibleTitles()).toHaveLength(3);

    fireEvent.click(chip("Crypto"));

    expect(chip("Crypto")).toHaveAttribute("aria-pressed", "true");
    expect(visibleTitles()).toEqual(["Bitcoin above $100k?"]);
    expect(lastPushedCategory()).toBe("Crypto");
  });

  it("combines multiple selected chips", async () => {
    render(<MarketsPage />);
    await screen.findByText("Bitcoin above $100k?");

    fireEvent.click(chip("Crypto"));
    fireEvent.click(chip("Sports"));

    expect(visibleTitles()).toEqual([
      "Bitcoin above $100k?",
      "Champions League winner",
    ]);
    expect(screen.queryByText("Fed rate cut in March?")).not.toBeInTheDocument();
    expect(lastPushedCategory()).toBe("Sports,Crypto");

    // Toggling a selected chip off removes only that category.
    fireEvent.click(chip("Crypto"));
    expect(visibleTitles()).toEqual(["Champions League winner"]);
    expect(lastPushedCategory()).toBe("Sports");
  });

  it("restores multi-select state from the URL", async () => {
    mockSearch = "category=Finance,Sports";
    render(<MarketsPage />);
    await screen.findByText("Champions League winner");

    expect(chip("Finance")).toHaveAttribute("aria-pressed", "true");
    expect(chip("Sports")).toHaveAttribute("aria-pressed", "true");
    expect(visibleTitles()).toEqual([
      "Champions League winner",
      "Fed rate cut in March?",
    ]);
  });

  it("loads the next page and shows the end state when exhausted", async () => {
    const firstPage = Array.from({ length: 12 }, (_, index) => ({
      ...mockMarkets[index % mockMarkets.length],
      id: `page-0-${index}`,
      title: `Market ${index}`,
    }));
    const secondPage = [{ ...mockMarkets[0], id: "page-1-0", title: "Next page market" }];
    mockGetMarkets.mockImplementation(async (url) =>
      url.includes("page=0") ? firstPage : secondPage,
    );

    render(<MarketsPage />);
    await screen.findByText("Market 0");

    fireEvent.click(screen.getByRole("button", { name: /load more markets/i }));

    await screen.findByText("Next page market");
    expect(mockGetMarkets).toHaveBeenNthCalledWith(
      2,
      "/markets?page=1&limit=12",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(
      screen.getByText("You've reached the end of the list"),
    ).toBeInTheDocument();
  });

  it("shows a loading status while another page is being fetched", async () => {
    mockIsLoadingMore = true;
    render(<MarketsPage />);

    await screen.findByText("Bitcoin above $100k?");
    expect(
      screen.getByRole("status", { name: /loading more markets/i }),
    ).toBeInTheDocument();
  });

  it("restores category selections when navigating back and forward", async () => {
    const { rerender } = render(<MarketsPage />);
    await screen.findByText("Bitcoin above $100k?");

    fireEvent.click(chip("Crypto"));
    expect(chip("Crypto")).toHaveAttribute("aria-pressed", "true");

    mockSearch = "category=Crypto";
    rerender(<MarketsPage />);
    mockSearch = "";
    rerender(<MarketsPage />);
    expect(chip("Crypto")).toHaveAttribute("aria-pressed", "false");

    mockSearch = "category=Crypto";
    rerender(<MarketsPage />);
    expect(chip("Crypto")).toHaveAttribute("aria-pressed", "true");
  });

  it("clears the filter and the URL when clear is clicked", async () => {
    render(<MarketsPage />);
    await screen.findByText("Bitcoin above $100k?");

    fireEvent.click(chip("Crypto"));
    fireEvent.click(chip("Finance"));
    expect(visibleTitles()).toHaveLength(2);

    fireEvent.click(
      screen.getByRole("button", { name: /clear category filters/i }),
    );

    expect(visibleTitles()).toHaveLength(3);
    expect(chip("Crypto")).toHaveAttribute("aria-pressed", "false");
    expect(chip("Finance")).toHaveAttribute("aria-pressed", "false");
    expect(lastPushedCategory()).toBeNull();
    expect(
      screen.queryByRole("button", { name: /clear category filters/i }),
    ).not.toBeInTheDocument();
  });
});

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("MarketsPage debounced search", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mockPush.mockClear();
    mockSearch = "";
    mockIsLoadingMore = false;
    mockGetMarkets.mockReset();
    mockGetMarkets.mockImplementation(async () => mockMarkets);
    sessionStorage.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function renderLoadedPage() {
    render(<MarketsPage />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByText("Bitcoin above $100k?")).toBeInTheDocument();
    mockGetMarkets.mockClear();
  }

  it("fires at most one query per debounce window while typing and shows a subtle searching indicator", async () => {
    await renderLoadedPage();

    const deferred = createDeferred<typeof mockMarkets>();
    mockGetMarkets.mockImplementationOnce(() => deferred.promise);

    const input = screen.getByRole("textbox", { name: /search markets/i });

    // Rapid keystrokes within a single 300ms debounce window
    fireEvent.change(input, { target: { value: "b" } });
    act(() => {
      vi.advanceTimersByTime(100);
    });
    fireEvent.change(input, { target: { value: "bi" } });
    act(() => {
      vi.advanceTimersByTime(100);
    });
    fireEvent.change(input, { target: { value: "bit" } });
    act(() => {
      vi.advanceTimersByTime(100);
    });
    fireEvent.change(input, { target: { value: "bitcoin" } });

    // Still inside the debounce window: no API call yet, subtle indicator visible
    expect(mockGetMarkets).not.toHaveBeenCalled();
    expect(
      screen.getByRole("status", { name: /searching markets/i }),
    ).toBeInTheDocument();

    // Advance past the 300ms debounce window
    await act(async () => {
      vi.advanceTimersByTime(300);
      await Promise.resolve();
    });

    // Exactly one query fired for the entire burst
    expect(mockGetMarkets).toHaveBeenCalledTimes(1);
    expect(mockGetMarkets).toHaveBeenCalledWith(
      "/markets?page=0&limit=12&search=bitcoin",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(
      screen.getByRole("status", { name: /searching markets/i }),
    ).toBeInTheDocument();

    // Resolve the search response
    await act(async () => {
      deferred.resolve([mockMarkets[0]]);
      await Promise.resolve();
    });

    expect(visibleTitles()).toEqual(["Bitcoin above $100k?"]);
    expect(
      screen.queryByRole("status", { name: /searching markets/i }),
    ).not.toBeInTheDocument();
  });

  it("cancels and ignores a superseded in-flight request when input changes", async () => {
    await renderLoadedPage();

    const firstDeferred = createDeferred<typeof mockMarkets>();
    const secondDeferred = createDeferred<typeof mockMarkets>();
    const signals: Array<AbortSignal | undefined> = [];

    mockGetMarkets
      .mockImplementationOnce((_url, options) => {
        signals.push(options?.signal);
        return firstDeferred.promise;
      })
      .mockImplementationOnce((_url, options) => {
        signals.push(options?.signal);
        return secondDeferred.promise;
      });

    const input = screen.getByRole("textbox", { name: /search markets/i });

    // Start first query ("bitcoin")
    fireEvent.change(input, { target: { value: "bitcoin" } });
    await act(async () => {
      vi.advanceTimersByTime(300);
      await Promise.resolve();
    });

    expect(mockGetMarkets).toHaveBeenCalledTimes(1);
    expect(signals[0]?.aborted).toBe(false);

    // User changes input while first request is still in flight
    fireEvent.change(input, { target: { value: "sports" } });

    // In-flight request is aborted immediately on input change
    expect(signals[0]?.aborted).toBe(true);

    // Even if the superseded request later resolves with stale data, it is ignored
    await act(async () => {
      firstDeferred.resolve([
        {
          ...mockMarkets[0],
          id: "stale-1",
          title: "Stale Bitcoin Result",
        },
      ]);
      await Promise.resolve();
    });
    expect(screen.queryByText("Stale Bitcoin Result")).not.toBeInTheDocument();

    // Debounce completes for the new query ("sports")
    await act(async () => {
      vi.advanceTimersByTime(300);
      await Promise.resolve();
    });

    expect(mockGetMarkets).toHaveBeenCalledTimes(2);
    expect(mockGetMarkets).toHaveBeenLastCalledWith(
      "/markets?page=0&limit=12&search=sports",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(signals[1]?.aborted).toBe(false);

    await act(async () => {
      secondDeferred.resolve([mockMarkets[1]]);
      await Promise.resolve();
    });

    expect(visibleTitles()).toEqual(["Champions League winner"]);
  });

  it("ensures the latest input always wins even when responses resolve out of order", async () => {
    await renderLoadedPage();

    const firstDeferred = createDeferred<typeof mockMarkets>();
    const secondDeferred = createDeferred<typeof mockMarkets>();

    mockGetMarkets
      .mockImplementationOnce(() => firstDeferred.promise)
      .mockImplementationOnce(() => secondDeferred.promise);

    const input = screen.getByRole("textbox", { name: /search markets/i });

    // Fire first query ("crypto")
    fireEvent.change(input, { target: { value: "crypto" } });
    await act(async () => {
      vi.advanceTimersByTime(300);
      await Promise.resolve();
    });

    // Fire second query ("finance")
    fireEvent.change(input, { target: { value: "finance" } });
    await act(async () => {
      vi.advanceTimersByTime(300);
      await Promise.resolve();
    });

    // Latest query ("finance") resolves first
    await act(async () => {
      secondDeferred.resolve([mockMarkets[2]]);
      await Promise.resolve();
    });
    expect(visibleTitles()).toEqual(["Fed rate cut in March?"]);

    // Older query ("crypto") resolves later and must not overwrite the latest results
    await act(async () => {
      firstDeferred.resolve([mockMarkets[0]]);
      await Promise.resolve();
    });
    expect(visibleTitles()).toEqual(["Fed rate cut in March?"]);
  });
});
