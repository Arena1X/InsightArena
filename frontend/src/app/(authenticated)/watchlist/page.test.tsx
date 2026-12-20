import React from "react";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import WatchlistPage from "./page";

const mocks = vi.hoisted(() => ({
  getMarkets: vi.fn(),
  toggleFavorite: vi.fn(),
  favoriteIds: new Set<string>(),
}));

vi.mock("@/lib/api", () => ({
  apiClient: { get: mocks.getMarkets },
}));

vi.mock("@/context/FavoritesContext", () => ({
  useFavorites: () => ({
    favoriteIds: mocks.favoriteIds,
    toggleFavorite: mocks.toggleFavorite,
    isLoading: false,
  }),
}));

vi.mock("@/hooks/useLiveOddsWithAlerts", () => ({
  useLiveOddsWithAlerts: vi.fn(),
}));

vi.mock("@/component/MarketCard", () => ({
  default: ({ market }: { market: { title: string } }) => (
    <div data-testid="market-card">{market.title}</div>
  ),
}));

vi.mock("@/component/PriceAlertManager", () => ({
  default: () => <div data-testid="price-alert-manager" />,
}));

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...props
  }: React.ComponentProps<"a"> & { href: string }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

const market = {
  id: "market-1",
  title: "Bitcoin reaches $100k",
  category: "Crypto",
  probability: 0.6,
  totalStaked: 100,
  closeAt: "2099-01-01T00:00:00Z",
  status: "active",
};

describe("WatchlistPage", () => {
  beforeEach(() => {
    mocks.getMarkets.mockReset().mockResolvedValue([]);
    mocks.toggleFavorite.mockReset();
    mocks.favoriteIds.clear();
  });

  it("shows onboarding guidance and a primary browse action when empty", async () => {
    render(<WatchlistPage />);

    expect(await screen.findByText("Your Watchlist is Empty")).toBeInTheDocument();
    expect(
      screen.getByText(/click the heart icon on any market to save it here/i),
    ).toBeInTheDocument();

    const browseLink = screen.getByRole("link", { name: "Browse Markets" });
    expect(browseLink).toHaveAttribute("href", "/markets");
    expect(browseLink).toHaveClass("bg-primary");
  });

  it("hides the empty state when favorited markets are available", async () => {
    mocks.getMarkets.mockResolvedValue([market]);
    mocks.favoriteIds.add(market.id);

    render(<WatchlistPage />);

    expect(await screen.findByTestId("market-card")).toHaveTextContent(
      "Bitcoin reaches $100k",
    );
    expect(screen.queryByText("Your Watchlist is Empty")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: "Browse Markets" }),
    ).not.toBeInTheDocument();
  });
});
