import { render, screen, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { WalletBalanceDisplay } from "./WalletBalanceDisplay";

const mockUseWallet = vi.fn();
const mockUseWalletBalance = vi.fn();

vi.mock("@/context/WalletContext", () => ({
  useWallet: () => mockUseWallet(),
}));

vi.mock("@/hooks/useWalletBalance", () => ({
  useWalletBalance: () => mockUseWalletBalance(),
}));

describe("WalletBalanceDisplay", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUseWallet.mockReturnValue({ isAuthenticated: true });
  });

  it("renders formatted balance when authenticated", () => {
    mockUseWalletBalance.mockReturnValue({
      balance: { address: "GTEST123", balance: 1234.5, displayCurrency: "XLM" },
      loading: false,
      error: null,
      refetch: vi.fn(),
      isRefreshing: false,
    });

    render(<WalletBalanceDisplay />);

    expect(screen.getByText("1,234.50 XLM")).toBeInTheDocument();
    expect(screen.queryByTestId("balance-updating-indicator")).not.toBeInTheDocument();
  });

  it("shows subtle updating indicator during background refresh", () => {
    mockUseWalletBalance.mockReturnValue({
      balance: { address: "GTEST123", balance: 1234.5, displayCurrency: "XLM" },
      loading: false,
      error: null,
      refetch: vi.fn(),
      isRefreshing: true,
    });

    render(<WalletBalanceDisplay />);

    expect(screen.getByTestId("balance-updating-indicator")).toBeInTheDocument();
    expect(screen.getByLabelText("Refresh balance")).toBeDisabled();
  });

  it("calls refetch when refresh button is clicked", () => {
    const refetch = vi.fn();
    mockUseWalletBalance.mockReturnValue({
      balance: { address: "GTEST123", balance: 100, displayCurrency: "XLM" },
      loading: false,
      error: null,
      refetch,
      isRefreshing: false,
    });

    render(<WalletBalanceDisplay />);
    fireEvent.click(screen.getByLabelText("Refresh balance"));

    expect(refetch).toHaveBeenCalledTimes(1);
  });
});
