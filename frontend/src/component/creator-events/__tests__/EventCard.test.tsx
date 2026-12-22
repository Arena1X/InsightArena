import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { render, screen } from "@testing-library/react";
import EventCard from "../EventCard";
import type { CreatorEventCardProps } from "../EventCard";

const baseProps: CreatorEventCardProps = {
  title: "Championship Tournament",
  description: "Epic creator prediction challenge",
  creator: "TestCreator",
  matchesCount: 10,
  participants: 45,
  maxParticipants: 100,
  status: "Active",
  startsAt: "2026-01-15T12:00:00Z",
  endsAt: "2026-01-20T23:59:59Z",
  category: "Esports",
  onViewDetails: vi.fn(),
};

describe("EventCard Status Badges", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("TEST 1: displays Upcoming badge when event has not started", () => {
    // Set current time to before event start
    vi.setSystemTime(new Date("2026-01-10T10:00:00Z"));

    render(<EventCard {...baseProps} />);

    const timingBadge = screen.getByTestId("timing-status-badge");
    expect(timingBadge).toHaveTextContent("Upcoming");
  });

  it("TEST 2: displays Live badge when event is currently active", () => {
    // Set current time to during event
    vi.setSystemTime(new Date("2026-01-17T15:00:00Z"));

    render(<EventCard {...baseProps} />);

    const timingBadge = screen.getByTestId("timing-status-badge");
    expect(timingBadge).toHaveTextContent("Live");
  });

  it("TEST 3: displays Ended badge when event has completed", () => {
    // Set current time to after event end
    vi.setSystemTime(new Date("2026-01-25T10:00:00Z"));

    render(<EventCard {...baseProps} />);

    const timingBadge = screen.getByTestId("timing-status-badge");
    expect(timingBadge).toHaveTextContent("Ended");
  });

  it("TEST 4: every timing status badge contains visible text label", () => {
    const statuses = [
      { time: "2026-01-10T10:00:00Z", expectedLabel: "Upcoming" },
      { time: "2026-01-17T15:00:00Z", expectedLabel: "Live" },
      { time: "2026-01-25T10:00:00Z", expectedLabel: "Ended" },
    ];

    statuses.forEach(({ time, expectedLabel }) => {
      vi.setSystemTime(new Date(time));
      const { unmount } = render(<EventCard {...baseProps} />);

      const timingBadge = screen.getByTestId("timing-status-badge");
      expect(timingBadge).toHaveTextContent(expectedLabel);
      expect(timingBadge.textContent).toBeTruthy();

      unmount();
    });
  });

  it("TEST 5: each timing status uses expected visual styling", () => {
    const statusStyles = [
      { time: "2026-01-10T10:00:00Z", status: "Upcoming", colorClass: "text-blue-300" },
      { time: "2026-01-17T15:00:00Z", status: "Live", colorClass: "text-green-300" },
      { time: "2026-01-25T10:00:00Z", status: "Ended", colorClass: "text-gray-300" },
    ];

    statusStyles.forEach(({ time, status, colorClass }) => {
      vi.setSystemTime(new Date(time));
      const { unmount } = render(<EventCard {...baseProps} />);

      const timingBadge = screen.getByTestId("timing-status-badge");
      expect(timingBadge).toHaveTextContent(status);
      expect(timingBadge).toHaveClass(colorClass);

      unmount();
    });
  });

  it("TEST 6: badge text meets accessibility contrast requirements", () => {
    // Verify badges use Tailwind classes that meet WCAG AA standards
    const statuses = [
      { time: "2026-01-10T10:00:00Z", expectedClass: "text-blue-300" },
      { time: "2026-01-17T15:00:00Z", expectedClass: "text-green-300" },
      { time: "2026-01-25T10:00:00Z", expectedClass: "text-gray-300" },
    ];

    statuses.forEach(({ time, expectedClass }) => {
      vi.setSystemTime(new Date(time));
      const { unmount } = render(<EventCard {...baseProps} />);

      const timingBadge = screen.getByTestId("timing-status-badge");
      // text-*-300 on dark bg (bg-*-500/10) provides sufficient contrast
      expect(timingBadge).toHaveClass(expectedClass);
      expect(timingBadge).toHaveClass("border");
      expect(timingBadge).toHaveClass("px-3");
      expect(timingBadge).toHaveClass("py-1");

      unmount();
    });
  });

  it("TEST 7: status is correct at exact event start boundary", () => {
    // Set time to exactly the start time
    vi.setSystemTime(new Date("2026-01-15T12:00:00Z"));

    render(<EventCard {...baseProps} />);

    const timingBadge = screen.getByTestId("timing-status-badge");
    // At exact start time, event should be Live
    expect(timingBadge).toHaveTextContent("Live");
  });

  it("TEST 8: status is correct at exact event end boundary", () => {
    // Event ends at 23:59:59Z, so test times around that boundary
    
    // One second before end: should be Live
    vi.setSystemTime(new Date("2026-01-20T23:59:58Z"));
    const { unmount } = render(<EventCard {...baseProps} />);
    expect(screen.getByTestId("timing-status-badge")).toHaveTextContent("Live");
    unmount();

    // At exact end time: should be Live (at the boundary, inclusive)
    vi.setSystemTime(new Date("2026-01-20T23:59:59Z"));
    const { unmount: unmount2 } = render(<EventCard {...baseProps} />);
    expect(screen.getByTestId("timing-status-badge")).toHaveTextContent("Live");
    unmount2();

    // One second after end time: should be Ended
    vi.setSystemTime(new Date("2026-01-21T00:00:00Z"));
    render(<EventCard {...baseProps} />);
    expect(screen.getByTestId("timing-status-badge")).toHaveTextContent("Ended");
  });

  it("TEST 9: timing status is independent of lifecycle status prop", () => {
    // Event can be Active (lifecycle) but Upcoming (timing)
    vi.setSystemTime(new Date("2026-01-10T10:00:00Z"));

    const { rerender } = render(<EventCard {...baseProps} status="Active" />);
    expect(screen.getByTestId("timing-status-badge")).toHaveTextContent("Upcoming");
    expect(screen.getByText("Active")).toBeInTheDocument();

    // Event can be Completed (lifecycle) but still show timing-based Ended
    rerender(<EventCard {...baseProps} status="Completed" />);
    expect(screen.getByTestId("timing-status-badge")).toHaveTextContent("Upcoming");
    expect(screen.getByText("Completed")).toBeInTheDocument();
  });

  it("TEST 10: handles invalid timestamps safely", () => {
    vi.setSystemTime(new Date("2026-01-17T15:00:00Z"));

    // Invalid start time
    const { rerender } = render(
      <EventCard {...baseProps} startsAt="invalid-date" />
    );
    const timingBadge = screen.getByTestId("timing-status-badge");
    // Should default to Upcoming for invalid dates
    expect(timingBadge).toHaveTextContent("Upcoming");

    // Invalid end time
    rerender(<EventCard {...baseProps} endsAt="invalid-date" />);
    expect(screen.getByTestId("timing-status-badge")).toHaveTextContent("Upcoming");
  });

  it("TEST 11: existing event card content remains visible", () => {
    vi.setSystemTime(new Date("2026-01-17T15:00:00Z"));

    render(<EventCard {...baseProps} />);

    // Verify all existing content is still present
    expect(screen.getByText("Championship Tournament")).toBeInTheDocument();
    expect(screen.getByText("Epic creator prediction challenge")).toBeInTheDocument();
    expect(screen.getByText("TestCreator")).toBeInTheDocument();
    expect(screen.getByText("10")).toBeInTheDocument(); // matchesCount
    expect(screen.getByText("45/100")).toBeInTheDocument(); // participants
    expect(screen.getByText("Esports")).toBeInTheDocument();
    expect(screen.getByText("Active")).toBeInTheDocument(); // lifecycle status
    expect(screen.getByText("View Details")).toBeInTheDocument();
  });

  it("TEST 12: existing event card interactions continue working", () => {
    vi.setSystemTime(new Date("2026-01-17T15:00:00Z"));
    const onViewDetails = vi.fn();

    render(<EventCard {...baseProps} onViewDetails={onViewDetails} />);

    const viewButton = screen.getByText("View Details");
    viewButton.click();

    expect(onViewDetails).toHaveBeenCalledOnce();
  });

  it("TEST 13: badge styling is accessible in dark theme", () => {
    vi.setSystemTime(new Date("2026-01-17T15:00:00Z"));

    render(<EventCard {...baseProps} />);

    const timingBadge = screen.getByTestId("timing-status-badge");

    // Verify dark theme-compatible classes
    expect(timingBadge).toHaveClass("bg-green-500/10"); // Semi-transparent background
    expect(timingBadge).toHaveClass("text-green-300"); // Light text on dark bg
    expect(timingBadge).toHaveClass("border-green-500/20"); // Subtle border
    expect(timingBadge).toHaveClass("rounded-full");
    expect(timingBadge).toHaveClass("px-3");
    expect(timingBadge).toHaveClass("py-1");
  });

  it("TEST 14: status updates correctly when time progresses", () => {
    // Start before event
    vi.setSystemTime(new Date("2026-01-10T10:00:00Z"));

    const { rerender } = render(<EventCard {...baseProps} />);
    expect(screen.getByTestId("timing-status-badge")).toHaveTextContent("Upcoming");

    // Progress to during event
    vi.setSystemTime(new Date("2026-01-17T15:00:00Z"));
    rerender(<EventCard {...baseProps} />);
    expect(screen.getByTestId("timing-status-badge")).toHaveTextContent("Live");

    // Progress to after event
    vi.setSystemTime(new Date("2026-01-25T10:00:00Z"));
    rerender(<EventCard {...baseProps} />);
    expect(screen.getByTestId("timing-status-badge")).toHaveTextContent("Ended");
  });

  it("displays both lifecycle status and timing status badges", () => {
    vi.setSystemTime(new Date("2026-01-17T15:00:00Z"));

    render(<EventCard {...baseProps} />);

    // Both badges should be present
    expect(screen.getByText("Active")).toBeInTheDocument(); // Lifecycle status
    expect(screen.getByText("Live")).toBeInTheDocument(); // Timing status
  });

  it("renders timing badge with proper semantic HTML", () => {
    vi.setSystemTime(new Date("2026-01-17T15:00:00Z"));

    render(<EventCard {...baseProps} />);

    const timingBadge = screen.getByTestId("timing-status-badge");
    expect(timingBadge.tagName).toBe("SPAN");
    expect(timingBadge).toHaveClass("inline-flex");
    expect(timingBadge).toHaveClass("items-center");
  });

  it("handles events with same start and end time", () => {
    const sameTime = "2026-01-15T12:00:00Z";
    
    // Before the time
    vi.setSystemTime(new Date("2026-01-15T11:59:59Z"));
    const { rerender } = render(
      <EventCard
        {...baseProps}
        startsAt={sameTime}
        endsAt={sameTime}
      />
    );
    expect(screen.getByTestId("timing-status-badge")).toHaveTextContent("Upcoming");

    // At exact boundary (start = end), should be Live
    vi.setSystemTime(new Date("2026-01-15T12:00:00Z"));
    rerender(
      <EventCard
        {...baseProps}
        startsAt={sameTime}
        endsAt={sameTime}
      />
    );
    const timingBadge = screen.getByTestId("timing-status-badge");
    // When start === end === now, event is Live (started but not yet past end)
    expect(timingBadge).toHaveTextContent("Live");

    // After the time
    vi.setSystemTime(new Date("2026-01-15T12:00:01Z"));
    rerender(
      <EventCard
        {...baseProps}
        startsAt={sameTime}
        endsAt={sameTime}
      />
    );
    expect(screen.getByTestId("timing-status-badge")).toHaveTextContent("Ended");
  });

  it("handles future events far in advance", () => {
    vi.setSystemTime(new Date("2025-01-01T00:00:00Z"));

    render(<EventCard {...baseProps} />);

    const timingBadge = screen.getByTestId("timing-status-badge");
    expect(timingBadge).toHaveTextContent("Upcoming");
  });

  it("handles past events long after completion", () => {
    vi.setSystemTime(new Date("2027-01-01T00:00:00Z"));

    render(<EventCard {...baseProps} />);

    const timingBadge = screen.getByTestId("timing-status-badge");
    expect(timingBadge).toHaveTextContent("Ended");
  });
});
