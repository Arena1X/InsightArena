import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import PriceAlertManager from "./PriceAlertManager";

const updateAlert = vi.fn();

vi.mock("@/context/PriceAlertContext", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/context/PriceAlertContext")>()),
  usePriceAlerts: () => ({
    getAlertsForMarket: () => [
      {
        id: "alert-1",
        marketId: "market-1",
        outcome: "YES",
        targetOdds: 0.6,
        direction: "above",
        enabled: true,
        createdAt: "2026-01-01T00:00:00Z",
      },
    ],
    addAlert: vi.fn(),
    updateAlert,
    removeAlert: vi.fn(),
  }),
}));

describe("PriceAlertManager inline editing", () => {
  beforeEach(() => {
    updateAlert.mockReset().mockResolvedValue(undefined);
    render(<PriceAlertManager marketId="market-1" marketTitle="Market 1" />);
    fireEvent.click(screen.getByRole("button", { name: "Edit alert" }));
  });

  it("saves an edited threshold and direction, then closes the editor", async () => {
    const input = screen.getByLabelText("YES odds (%)");
    expect(input).toHaveValue(60);

    fireEvent.change(input, { target: { value: "72.5" } });
    fireEvent.change(screen.getByLabelText("Alert direction"), {
      target: { value: "below" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(updateAlert).toHaveBeenCalledWith("alert-1", {
      targetOdds: 0.725,
      direction: "below",
    });
    await waitFor(() =>
      expect(screen.queryByLabelText("YES odds (%)")).not.toBeInTheDocument(),
    );
  });

  it("rejects an out-of-bounds threshold with a message", () => {
    fireEvent.change(screen.getByLabelText("YES odds (%)"), {
      target: { value: "120" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Target odds must be between 0 and 100",
    );
    expect(updateAlert).not.toHaveBeenCalled();
  });
});
