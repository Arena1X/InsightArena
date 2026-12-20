"use client";

import { useEffect, useState, useMemo, useCallback, useRef } from "react";
import { useSearchParams, useRouter } from "next/navigation";
import {
  apiClient,
  ApiError,
  sortMarkets,
  isEndingSoon,
  MARKET_SORT_OPTIONS,
  type MarketSortKey,
} from "@/lib/api";
import { useFavorites } from "@/context/FavoritesContext";
import { usePredictionSlip } from "@/context/PredictionSlipContext";
import { useInfiniteScroll } from "@/hooks/useInfiniteScroll";
import { useDebounce } from "@/hooks/useDebounce";
import MarketCard from "@/component/MarketCard";
import { MarketsPageLoadingSkeleton } from "@/component/loading-route-skeletons";
import { EmptyState } from "@/component/ui/empty-state";
import CategoryFilterChips, {
  filterByCategories,
  parseCategoriesParam,
  serializeCategories,
} from "@/component/markets/CategoryFilterChips";
import { Heart, AlertCircle, Inbox, Loader2, Search, X, Clock } from "lucide-react";

interface Market {
  id: string;
  title: string;
  category: string;
  probability: number;
  totalStaked: number;
  closeAt: string;
  status: string;
  createdAt?: string;
}

const CATEGORIES = ["Sports", "Finance", "Crypto", "Politics", "Tech"];
const STATUSES = ["All", "active", "upcoming", "closed"];
const PAGE_SIZE = 12;
const SCROLL_POSITION_KEY = "markets_scroll_position";

function isValidSortKey(value: string | null): value is MarketSortKey {
  return MARKET_SORT_OPTIONS.some((option) => option.key === value);
}

export default function MarketsPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const {
    favoriteIds,
    toggleFavorite,
    isLoading: favoritesLoading,
  } = useFavorites();
  const { addItem, openSlip } = usePredictionSlip();

  const [markets, setMarkets] = useState<Market[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const [hasMore, setHasMoreState] = useState(true);
  const [selectedCategories, setSelectedCategories] = useState<string[]>(
    () => parseCategoriesParam(searchParams.get("category"), CATEGORIES),
  );
  const [selectedStatus, setSelectedStatus] = useState<string>(
    searchParams.get("status") || "All",
  );
  const [endingSoonOnly, setEndingSoonOnly] = useState<boolean>(
    searchParams.get("endingSoon") === "1",
  );
  const [sortKey, setSortKey] = useState<MarketSortKey | null>(
    isValidSortKey(searchParams.get("sort")) ? (searchParams.get("sort") as MarketSortKey) : null,
  );
  const [searchQuery, setSearchQuery] = useState<string>(
    searchParams.get("q") || "",
  );
  const debouncedSearch = useDebounce(searchQuery, 300);
  const [viewMode, setViewMode] = useState<"all" | "favorites">(
    searchParams.get("view") === "favorites" ? "favorites" : "all",
  );

  const categoryParam = searchParams.get("category");
  const previousCategoryParam = useRef(categoryParam);

  useEffect(() => {
    const categoriesFromUrl = parseCategoriesParam(categoryParam, CATEGORIES);
    setSelectedCategories((current) =>
      current.length === categoriesFromUrl.length &&
      current.every((category, index) => category === categoriesFromUrl[index])
        ? current
        : categoriesFromUrl,
    );
  }, [categoryParam]);

  // Save scroll position before navigating away
  useEffect(() => {
    const saveScrollPosition = () => {
      sessionStorage.setItem(SCROLL_POSITION_KEY, String(window.scrollY));
    };
    window.addEventListener("beforeunload", saveScrollPosition);
    return () => {
      saveScrollPosition();
      window.removeEventListener("beforeunload", saveScrollPosition);
    };
  }, []);

  // Fetch markets (initial + paginated)
  const fetchMarketsPage = useCallback(async (pageNum: number) => {
    try {
      const data = await apiClient.get<Market[]>(
        `/markets?page=${pageNum}&limit=${PAGE_SIZE}`,
      );
      const newMarkets = data || [];

      if (pageNum === 0) {
        setMarkets(newMarkets);
      } else {
        setMarkets((prev) => {
          const ids = new Set(prev.map((m) => m.id));
          const filtered = newMarkets.filter((m) => !ids.has(m.id));
          return [...prev, ...filtered];
        });
      }

      setHasMoreState(newMarkets.length === PAGE_SIZE);
      setError(null);
    } catch (err) {
      const errorMessage =
        err instanceof ApiError ? err.message : "An unexpected error occurred";
      setError(errorMessage);
      setHasMoreState(false);
    }
  }, []);

  // Initial fetch
  useEffect(() => {
    setLoading(true);
    setPage(0);
    setMarkets([]);
    setHasMoreState(true);

    const fetchInitial = async () => {
      await fetchMarketsPage(0);
      setLoading(false);
    };

    fetchInitial();
  }, [fetchMarketsPage]);

  // Restore scroll position after markets are loaded (e.g. returning via back navigation)
  useEffect(() => {
    if (loading || markets.length === 0) return;
    const saved = sessionStorage.getItem(SCROLL_POSITION_KEY);
    if (!saved) return;
    sessionStorage.removeItem(SCROLL_POSITION_KEY);
    requestAnimationFrame(() => {
      window.scrollTo({ top: Number(saved), behavior: "instant" as ScrollBehavior });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, markets.length > 0]);

  // Infinite scroll handler
  const handleLoadMore = useCallback(async () => {
    const nextPage = page + 1;
    setPage(nextPage);
    await fetchMarketsPage(nextPage);
  }, [page, fetchMarketsPage]);

  const {
    observerTarget,
    isLoading: isLoadingMore,
    loadMore,
    announcement,
  } = useInfiniteScroll({
    onLoadMore: handleLoadMore,
    enabled: viewMode === "all" && hasMore && !loading,
  });

  // Update URL when category, status, sort, ending-soon, search, or view changes
  useEffect(() => {
    const categoryChangedInUrl =
      previousCategoryParam.current !== categoryParam;
    previousCategoryParam.current = categoryParam;
    if (categoryChangedInUrl) {
      return;
    }

    const params = new URLSearchParams(searchParams);
    if (selectedCategories.length === 0) {
      params.delete("category");
    } else {
      params.set("category", serializeCategories(selectedCategories));
    }
    if (selectedStatus === "All") {
      params.delete("status");
    } else {
      params.set("status", selectedStatus);
    }
    if (endingSoonOnly) {
      params.set("endingSoon", "1");
    } else {
      params.delete("endingSoon");
    }
    if (sortKey) {
      params.set("sort", sortKey);
    } else {
      params.delete("sort");
    }
    if (debouncedSearch) {
      params.set("q", debouncedSearch);
    } else {
      params.delete("q");
    }
    if (viewMode === "favorites") {
      params.set("view", "favorites");
    } else {
      params.delete("view");
    }
    const query = params.toString();
    if (query !== searchParams.toString()) {
      router.push(query ? `?${query}` : "?");
    }
  }, [
    selectedCategories,
    selectedStatus,
    endingSoonOnly,
    sortKey,
    debouncedSearch,
    viewMode,
    router,
    searchParams,
    categoryParam,
  ]);

  // Filter markets by category, status, ending-soon, search, and favorites; then sort
  const filteredMarkets = useMemo(() => {
    let filtered = filterByCategories(markets, selectedCategories);

    if (selectedStatus !== "All") {
      filtered = filtered.filter(
        (m) => m.status.toLowerCase() === selectedStatus.toLowerCase(),
      );
    }

    if (endingSoonOnly) {
      filtered = filtered.filter((m) => isEndingSoon(m.closeAt));
    }

    if (debouncedSearch) {
      const q = debouncedSearch.toLowerCase();
      filtered = filtered.filter(
        (m) =>
          m.title.toLowerCase().includes(q) ||
          m.category.toLowerCase().includes(q),
      );
    }

    if (viewMode === "favorites") {
      filtered = filtered.filter((m) => favoriteIds.has(m.id));
    }

    if (sortKey) {
      filtered = sortMarkets(filtered, sortKey);
    }

    return filtered;
  }, [
    markets,
    selectedCategories,
    selectedStatus,
    endingSoonOnly,
    debouncedSearch,
    viewMode,
    favoriteIds,
    sortKey,
  ]);

  const handleCategoryToggle = useCallback((category: string) => {
    setSelectedCategories((prev) =>
      prev.includes(category)
        ? prev.filter((c) => c !== category)
        : CATEGORIES.filter((c) => c === category || prev.includes(c)),
    );
  }, []);

  const handleClearCategories = useCallback(() => {
    setSelectedCategories([]);
  }, []);

  const handleStatusChange = useCallback((status: string) => {
    setSelectedStatus(status);
  }, []);

  const handleSortChange = useCallback((key: MarketSortKey) => {
    setSortKey((prev) => (prev === key ? null : key));
  }, []);

  const handleClearAll = useCallback(() => {
    setSelectedCategories([]);
    setSelectedStatus("All");
    setEndingSoonOnly(false);
    setSortKey(null);
    setSearchQuery("");
  }, []);

  const hasActiveFilters =
    selectedCategories.length > 0 ||
    selectedStatus !== "All" ||
    endingSoonOnly ||
    sortKey !== null ||
    debouncedSearch !== "";

  const handleViewModeChange = useCallback((mode: "all" | "favorites") => {
    setViewMode(mode);
  }, []);

  const handleFavoriteToggle = useCallback(
    (marketId: string) => {
      toggleFavorite(marketId);
    },
    [toggleFavorite],
  );

  const handlePredict = useCallback((marketId: string) => {
    const market = markets.find((m) => m.id === marketId);
    if (market) {
      addItem({
        marketId: market.id,
        marketTitle: market.title,
        category: market.category,
        outcome: "Yes",
        odds: market.probability > 0 ? 1 / market.probability : 2,
      });
      openSlip();
    }
  }, [markets, addItem, openSlip]);

  // Category counts
  const categoryCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    CATEGORIES.forEach((cat) => {
      counts[cat] = markets.filter(
        (m) => m.category.toLowerCase() === cat.toLowerCase(),
      ).length;
    });
    return counts;
  }, [markets]);

  if (loading || favoritesLoading) return <MarketsPageLoadingSkeleton />;

  return (
    <div className="min-h-screen bg-gradient-to-br from-gray-900 via-black to-gray-900 p-6 md:p-10">
      <div className="mx-auto max-w-7xl">
        {/* Header */}
        <div className="mb-8">
          <h1 className="text-3xl font-bold text-white">Markets</h1>
          <p className="mt-2 text-gray-400">
            Browse and predict on various markets
          </p>
        </div>

        {/* Search Bar */}
        <div className="relative mb-6">
          <Search className="absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search markets by title or category…"
            className="w-full rounded-xl border border-white/10 bg-white/5 py-3 pl-11 pr-10 text-sm text-white outline-none transition focus:border-orange-400 focus:ring-2 focus:ring-orange-400/20 placeholder:text-slate-500"
            aria-label="Search markets"
          />
          {searchQuery && (
            <button
              onClick={() => setSearchQuery("")}
              className="absolute right-4 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white transition"
              aria-label="Clear search"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>

        {/* View Mode Tabs */}
        <div className="mb-6 flex gap-2">
          <button
            onClick={() => handleViewModeChange("all")}
            className={`rounded-lg px-4 py-2 font-medium transition-colors ${
              viewMode === "all"
                ? "bg-primary text-primary-foreground"
                : "bg-white/10 text-gray-300 hover:bg-white/20"
            }`}
          >
            All Markets
          </button>
          <button
            onClick={() => handleViewModeChange("favorites")}
            className={`flex items-center gap-2 rounded-lg px-4 py-2 font-medium transition-colors ${
              viewMode === "favorites"
                ? "bg-primary text-primary-foreground"
                : "bg-white/10 text-gray-300 hover:bg-white/20"
            }`}
          >
            <Heart size={16} />
            Watchlist{" "}
            {viewMode === "favorites" && `(${filteredMarkets.length})`}
          </button>
        </div>

        {/* Category Chips (multi-select) */}
        {viewMode === "all" && (
          <CategoryFilterChips
            categories={CATEGORIES}
            selected={selectedCategories}
            counts={categoryCounts}
            onToggle={handleCategoryToggle}
            onClear={handleClearCategories}
          />
        )}

        {/* Status + Ending Soon chips, Sort, Clear all */}
        {viewMode === "all" && (
          <div className="mb-6 flex flex-wrap items-center gap-4">
            <div className="flex flex-wrap gap-2">
              {STATUSES.map((status) => (
                <button
                  key={status}
                  onClick={() => handleStatusChange(status)}
                  className={`whitespace-nowrap rounded-full px-4 py-2 text-sm font-medium capitalize transition-all ${
                    selectedStatus === status
                      ? "bg-orange-500 text-white"
                      : "bg-white/10 text-gray-300 hover:bg-white/20"
                  }`}
                  aria-pressed={selectedStatus === status}
                >
                  {status}
                </button>
              ))}
              <button
                onClick={() => setEndingSoonOnly((prev) => !prev)}
                className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-4 py-2 text-sm font-medium transition-all ${
                  endingSoonOnly
                    ? "bg-orange-500 text-white"
                    : "bg-white/10 text-gray-300 hover:bg-white/20"
                }`}
                aria-pressed={endingSoonOnly}
              >
                <Clock size={14} />
                Ending Soon
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2 sm:ml-auto">
              <span className="text-xs uppercase tracking-wide text-gray-500">
                Sort
              </span>
              {MARKET_SORT_OPTIONS.map((option) => (
                <button
                  key={option.key}
                  onClick={() => handleSortChange(option.key)}
                  className={`whitespace-nowrap rounded-full px-3 py-1.5 text-xs font-medium transition-all ${
                    sortKey === option.key
                      ? "bg-orange-500 text-white"
                      : "bg-white/10 text-gray-300 hover:bg-white/20"
                  }`}
                  aria-pressed={sortKey === option.key}
                >
                  {option.label}
                </button>
              ))}
              {hasActiveFilters && (
                <button
                  onClick={handleClearAll}
                  className="whitespace-nowrap rounded-full px-3 py-1.5 text-xs font-medium text-gray-400 underline-offset-2 transition hover:text-white hover:underline"
                >
                  Clear all
                </button>
              )}
            </div>
          </div>
        )}

        {/* Error State */}
        {error && (
          <div className="mb-6 rounded-lg border border-red-500/50 bg-red-500/10 p-4">
            <div className="flex items-center gap-3 text-red-300">
              <AlertCircle size={20} />
              <div>
                <p className="font-semibold">Error loading markets</p>
                <p className="text-sm">{error}</p>
              </div>
            </div>
          </div>
        )}

        {/* Markets Grid */}
        {filteredMarkets.length > 0 ? (
          <>
            <div className="grid grid-cols-1 gap-6 md:grid-cols-2 lg:grid-cols-3">
              {filteredMarkets.map((market) => (
                <MarketCard
                  key={market.id}
                  market={market}
                  isFavorite={favoriteIds.has(market.id)}
                  onFavoriteToggle={() => handleFavoriteToggle(market.id)}
                  onPredict={() => handlePredict(market.id)}
                />
              ))}
            </div>

            {/* Infinite scroll trigger, load-more button, and ARIA announcement */}
            {viewMode === "all" && (
              <>
                <div
                  ref={observerTarget}
                  className="mt-12 flex justify-center"
                  aria-hidden="true"
                />

                {isLoadingMore && (
                  <div
                    role="status"
                    aria-label="Loading more markets"
                    className="flex justify-center py-8"
                  >
                    <Loader2 className="h-6 w-6 animate-spin text-[#4FD1C5]" />
                  </div>
                )}

                {hasMore && !isLoadingMore && (
                  <div className="mt-6 flex justify-center">
                    <button
                      type="button"
                      onClick={loadMore}
                      className="rounded-lg border border-white/10 bg-white/5 px-6 py-2.5 text-sm font-medium text-slate-300 transition hover:bg-white/10 hover:text-white focus:outline-none focus:ring-2 focus:ring-orange-400/50"
                    >
                      Load more markets
                    </button>
                  </div>
                )}

                {!hasMore && markets.length > 0 && (
                  <div className="mt-8 text-center">
                    <p className="text-sm text-slate-400">
                      You've reached the end of the list
                    </p>
                  </div>
                )}

                <div aria-live="polite" aria-atomic="true" className="sr-only">
                  {announcement}
                </div>
              </>
            )}
          </>
        ) : (
          <EmptyState
            icon={
              viewMode === "favorites" ? (
                <Heart size={32} />
              ) : (
                <Inbox size={32} />
              )
            }
            title={
              debouncedSearch
                ? "No Results Found"
                : viewMode === "favorites"
                  ? "No Favorite Markets Yet"
                  : selectedCategories.length === 0
                    ? "No Markets Available"
                    : `No ${selectedCategories.join(", ")} Markets`
            }
            description={
              debouncedSearch
                ? `No markets match "${debouncedSearch}". Try a different search term.`
                : viewMode === "favorites"
                  ? "Start adding markets to your watchlist to see them here. Click the heart icon on any market to favorite it."
                  : `No markets found in this category. Try selecting a different category or check back soon.`
            }
            action={
              viewMode === "favorites"
                ? {
                    label: "Browse Markets",
                    onClick: () => handleViewModeChange("all"),
                  }
                : undefined
            }
            variant="empty"
          />
        )}
      </div>
    </div>
  );
}
