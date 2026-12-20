import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import LeaderboardOverview from "./LeaderboardOverview";

vi.mock("@/lib/env", () => ({
  env: { API_URL: "", APP_URL: "https://insightarena.app" },
}));

const writeText = vi.fn<(text: string) => Promise<void>>();

function setNativeShare(share: ((data: ShareData) => Promise<void>) | undefined) {
  Object.defineProperty(navigator, "share", {
    configurable: true,
    writable: true,
    value: share,
  });
}

const shareableRank = {
  username: "Ada",
  rank: 7,
  score: 10240,
  season: "Season 4",
};

describe("LeaderboardOverview share card", () => {
  beforeEach(() => {
    writeText.mockReset().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    setNativeShare(undefined);
  });

  afterEach(() => {
    setNativeShare(undefined);
    vi.useRealTimers();
  });

  it("shows the current rank, score, and season", () => {
    render(
      <LeaderboardOverview
        shareableRank={shareableRank}
        stats={[{ label: "Your Rank", value: "#142" }]}
      />,
    );

    expect(
      screen.getByRole("region", { name: "Shareable leaderboard rank card" }),
    ).toHaveTextContent("Season 4");
    expect(screen.getByText("Ada · Rank #7")).toBeInTheDocument();
    expect(screen.getByText("10,240 points")).toBeInTheDocument();
    expect(screen.getByText("#7")).toBeInTheDocument();
  });

  it("copies a valid link containing the rank summary", async () => {
    render(<LeaderboardOverview shareableRank={shareableRank} stats={[]} />);

    fireEvent.click(
      await screen.findByRole("button", {
        name: /copy link to leaderboard/i,
      }),
    );

    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const copiedUrl = new URL(writeText.mock.calls[0][0]);

    expect(copiedUrl.origin).toBe("https://insightarena.app");
    expect(copiedUrl.pathname).toBe("/leaderboard/share");
    expect(copiedUrl.searchParams.get("username")).toBe("Ada");
    expect(copiedUrl.searchParams.get("rank")).toBe("7");
    expect(copiedUrl.searchParams.get("score")).toBe("10240");
    expect(copiedUrl.searchParams.get("season")).toBe("Season 4");
  });

  it("uses native share when it is supported", async () => {
    const share = vi.fn<(data: ShareData) => Promise<void>>().mockResolvedValue(undefined);
    setNativeShare(share);

    render(<LeaderboardOverview shareableRank={shareableRank} stats={[]} />);

    fireEvent.click(
      await screen.findByRole("button", { name: /share leaderboard/i }),
    );

    await waitFor(() => expect(share).toHaveBeenCalledTimes(1));
    const data = share.mock.calls[0][0];
    const sharedUrl = new URL(data.url!);

    expect(data.text).toContain("ranked #7");
    expect(data.text).toContain("10,240 points");
    expect(data.text).toContain("Season 4");
    expect(sharedUrl.pathname).toBe("/leaderboard/share");
    expect(sharedUrl.searchParams.get("rank")).toBe("7");
  });
});
