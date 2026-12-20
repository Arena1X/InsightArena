import { describe, expect, it } from "vitest";

import { generateMetadata } from "./page";

describe("leaderboard rank share metadata", () => {
  it("includes the shared rank, score, and season in Open Graph metadata", async () => {
    const metadata = await generateMetadata({
      searchParams: Promise.resolve({
        username: "Ada",
        rank: "7",
        score: "10240",
        season: "Season 4",
      }),
    });

    expect(metadata.title).toContain("Ada");
    expect(metadata.openGraph?.title).toContain("Leaderboard Rank");
    expect(metadata.openGraph?.description).toContain("#7");
    expect(metadata.openGraph?.description).toContain("10,240 points");
    expect(metadata.openGraph?.description).toContain("Season 4");
    expect(metadata.openGraph?.url).toContain("/leaderboard/share?");
  });
});
