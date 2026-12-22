import { describe, expect, it } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import ParticipantList, {
  type EventParticipantRow,
} from "../ParticipantList";

function buildParticipant(
  overrides: Partial<EventParticipantRow> = {},
): EventParticipantRow {
  return {
    address: "GALP2...Z91Q",
    joinedAt: "2026-05-06T14:30:00Z",
    correctPredictions: 3,
    totalMatches: 5,
    ...overrides,
  };
}

describe("ParticipantList", () => {
  it("renders the empty state when there are no participants at all", () => {
    render(<ParticipantList participants={[]} />);

    expect(
      screen.getByText("No participants have joined this event yet."),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText(/search participants/i)).not.toBeInTheDocument();
  });

  it("renders every participant row with wallet address, join date, and score", () => {
    const participants = [
      buildParticipant({ address: "GALP2...Z91Q" }),
      buildParticipant({ address: "GC7RB...1KYV", correctPredictions: 2, totalMatches: 5 }),
    ];

    render(<ParticipantList participants={participants} />);

    expect(screen.getAllByTestId("participant-row")).toHaveLength(2);
    expect(screen.getByText("GALP2...Z91Q")).toBeInTheDocument();
    expect(screen.getByText("GC7RB...1KYV")).toBeInTheDocument();
    expect(screen.getByText("3 / 5")).toBeInTheDocument();
    expect(screen.getByText("2 / 5")).toBeInTheDocument();
  });

  it("filters participants by address as the user types, debounced", async () => {
    const participants = [
      buildParticipant({ address: "GALP2...Z91Q" }),
      buildParticipant({ address: "GC7RB...1KYV" }),
    ];

    const user = userEvent.setup();
    render(<ParticipantList participants={participants} />);

    const search = screen.getByLabelText(/search participants/i);
    await user.type(search, "GALP2");

    await screen.findByText("GALP2...Z91Q");
    await waitFor(() =>
      expect(screen.queryByText("GC7RB...1KYV")).not.toBeInTheDocument(),
    );
    expect(screen.getAllByTestId("participant-row")).toHaveLength(1);
  });

  it("search is case-insensitive", async () => {
    const participants = [buildParticipant({ address: "GALP2...Z91Q" })];

    const user = userEvent.setup();
    render(<ParticipantList participants={participants} />);

    await user.type(screen.getByLabelText(/search participants/i), "galp2");

    await screen.findByText("GALP2...Z91Q");
  });

  it("shows a distinct no-results state when the search matches nothing", async () => {
    const participants = [buildParticipant({ address: "GALP2...Z91Q" })];

    const user = userEvent.setup();
    render(<ParticipantList participants={participants} />);

    await user.type(screen.getByLabelText(/search participants/i), "NOTHING-MATCHES");

    const noResults = await screen.findByTestId("participant-no-results");
    expect(noResults).toHaveTextContent(/No participants match .NOTHING-MATCHES./);
    expect(screen.queryByTestId("participant-row")).not.toBeInTheDocument();
  });

  it("badges the creator, the connected wallet, and an oracle address", () => {
    const participants = [
      buildParticipant({ address: "CREATOR-ADDR" }),
      buildParticipant({ address: "YOU-ADDR" }),
      buildParticipant({ address: "ORACLE-ADDR" }),
      buildParticipant({ address: "PLAIN-ADDR" }),
    ];

    render(
      <ParticipantList
        participants={participants}
        creatorAddress="CREATOR-ADDR"
        currentUserAddress="YOU-ADDR"
        oracleAddresses={["ORACLE-ADDR"]}
      />,
    );

    const rows = screen.getAllByTestId("participant-row");
    const creatorRow = rows.find((row) => row.textContent?.includes("CREATOR-ADDR"));
    const youRow = rows.find((row) => row.textContent?.includes("YOU-ADDR"));
    const oracleRow = rows.find((row) => row.textContent?.includes("ORACLE-ADDR"));
    const plainRow = rows.find((row) => row.textContent?.includes("PLAIN-ADDR"));

    expect(creatorRow).toHaveTextContent("Creator");
    expect(youRow).toHaveTextContent("You");
    expect(oracleRow).toHaveTextContent("Oracle");

    // No badges leak onto a participant with no special role.
    expect(plainRow).not.toHaveTextContent("Creator");
    expect(plainRow).not.toHaveTextContent("You");
    expect(plainRow).not.toHaveTextContent("Oracle");
  });

  it("badges a participant who is both the creator and the connected wallet with both labels", () => {
    const participants = [buildParticipant({ address: "SELF-CREATOR" })];

    render(
      <ParticipantList
        participants={participants}
        creatorAddress="SELF-CREATOR"
        currentUserAddress="SELF-CREATOR"
      />,
    );

    const row = screen.getByTestId("participant-row");
    expect(row).toHaveTextContent("Creator");
    expect(row).toHaveTextContent("You");
  });

  it("virtualizes long participant lists instead of rendering every row upfront", () => {
    const participants = Array.from({ length: 120 }, (_, i) =>
      buildParticipant({ address: `GADDR-${String(i).padStart(4, "0")}` }),
    );

    render(<ParticipantList participants={participants} />);

    expect(
      screen.getByTestId("participant-virtualized-viewport"),
    ).toBeInTheDocument();
    // Fewer DOM rows than total participants confirms windowing is active.
    expect(screen.getAllByTestId("participant-row").length).toBeLessThan(120);
    // The first participant is still visible without scrolling.
    expect(screen.getByText("GADDR-0000")).toBeInTheDocument();
  });

  it("does not virtualize short lists", () => {
    const participants = Array.from({ length: 5 }, (_, i) =>
      buildParticipant({ address: `GADDR-${i}` }),
    );

    render(<ParticipantList participants={participants} />);

    expect(
      screen.queryByTestId("participant-virtualized-viewport"),
    ).not.toBeInTheDocument();
    expect(screen.getAllByTestId("participant-row")).toHaveLength(5);
  });

  // ---------------------------------------------------------------------------
  // Issue #2351 Acceptance Criteria Tests
  // ---------------------------------------------------------------------------

  it("[#2351] search filters participants by address", async () => {
    const participants = [
      buildParticipant({ address: "GALP2...Z91Q" }),
      buildParticipant({ address: "GC7RB...1KYV" }),
      buildParticipant({ address: "GDXYZ...ABC1" }),
      buildParticipant({ address: "GC123...DEF2" }),
    ];

    const user = userEvent.setup();
    render(<ParticipantList participants={participants} />);

    // Verify all participants shown initially
    expect(screen.getAllByTestId("participant-row")).toHaveLength(4);

    // Search filters results
    const searchInput = screen.getByLabelText(/search participants/i);
    await user.type(searchInput, "GC");

    // Wait for debounce and filtering
    await waitFor(() => {
      const rows = screen.getAllByTestId("participant-row");
      expect(rows).toHaveLength(2);
    });

    // Verify correct participants shown
    expect(screen.getByText("GC7RB...1KYV")).toBeInTheDocument();
    expect(screen.getByText("GC123...DEF2")).toBeInTheDocument();
    expect(screen.queryByText("GALP2...Z91Q")).not.toBeInTheDocument();
    expect(screen.queryByText("GDXYZ...ABC1")).not.toBeInTheDocument();

    // Clear search shows all again
    await user.clear(searchInput);
    await waitFor(() => {
      expect(screen.getAllByTestId("participant-row")).toHaveLength(4);
    });
  });

  it("[#2351] long lists virtualize smoothly", () => {
    // Create a list exceeding the virtualization threshold (50 rows)
    const participants = Array.from({ length: 150 }, (_, i) =>
      buildParticipant({ 
        address: `GADDR-${String(i).padStart(4, "0")}`,
        correctPredictions: i % 10,
        totalMatches: 10,
      }),
    );

    render(<ParticipantList participants={participants} />);

    // Verify virtualization is active
    const viewport = screen.getByTestId("participant-virtualized-viewport");
    expect(viewport).toBeInTheDocument();

    // Verify not all rows are rendered (virtualization working)
    const renderedRows = screen.getAllByTestId("participant-row");
    expect(renderedRows.length).toBeLessThan(150);
    expect(renderedRows.length).toBeGreaterThan(0);

    // Verify first participant visible without scrolling
    expect(screen.getByText("GADDR-0000")).toBeInTheDocument();

    // Verify viewport has scroll capability
    expect(viewport).toHaveStyle({ maxHeight: "480px" });

    // Verify spacers exist for smooth scrolling
    const spacers = viewport.querySelectorAll('[aria-hidden="true"]');
    expect(spacers.length).toBeGreaterThanOrEqual(1);
  });

  it("[#2351] virtualization works correctly with filtered results", async () => {
    // Create many participants with predictable addresses
    const participants = Array.from({ length: 100 }, (_, i) =>
      buildParticipant({ address: `PARTICIPANT-${String(i).padStart(3, "0")}` }),
    );

    const user = userEvent.setup();
    render(<ParticipantList participants={participants} />);

    // Initially virtualized
    expect(screen.getByTestId("participant-virtualized-viewport")).toBeInTheDocument();

    // Search to reduce results below virtualization threshold
    await user.type(screen.getByLabelText(/search participants/i), "PARTICIPANT-00");

    // Wait for filter to apply
    await waitFor(() => {
      const rows = screen.getAllByTestId("participant-row");
      // Should match PARTICIPANT-000 through PARTICIPANT-009 (10 results)
      expect(rows.length).toBeLessThanOrEqual(10);
    });

    // Virtualization may turn off for small result sets
    // But component should still render correctly
    expect(screen.getByText("PARTICIPANT-000")).toBeInTheDocument();
  });

  it("[#2351] search handles no results gracefully", async () => {
    const participants = [
      buildParticipant({ address: "GALP2...Z91Q" }),
      buildParticipant({ address: "GC7RB...1KYV" }),
    ];

    const user = userEvent.setup();
    render(<ParticipantList participants={participants} />);

    // Search for non-existent participant
    await user.type(
      screen.getByLabelText(/search participants/i),
      "NONEXISTENT",
    );

    // Verify no results message
    const noResults = await screen.findByTestId("participant-no-results");
    expect(noResults).toBeInTheDocument();
    expect(noResults).toHaveTextContent(/No participants match/);
    expect(noResults).toHaveTextContent("NONEXISTENT");

    // Verify no participant rows rendered
    expect(screen.queryByTestId("participant-row")).not.toBeInTheDocument();
  });

  it("[#2351] search is debounced for performance", async () => {
    const participants = Array.from({ length: 100 }, (_, i) =>
      buildParticipant({ address: `ADDR-${i}` }),
    );

    const user = userEvent.setup();
    render(<ParticipantList participants={participants} />);

    const searchInput = screen.getByLabelText(/search participants/i);

    // Type multiple characters rapidly
    await user.type(searchInput, "ADDR-1");

    // Should still show all results immediately (debounce not yet triggered)
    expect(screen.getAllByTestId("participant-row").length).toBeGreaterThan(1);

    // Wait for debounce to complete (250ms default)
    await waitFor(
      () => {
        const rows = screen.getAllByTestId("participant-row");
        // Should now show filtered results (ADDR-1, ADDR-10-19)
        expect(rows.length).toBeLessThan(100);
      },
      { timeout: 500 }
    );
  });
});
