import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { calculateCountdown, useCountdown } from "./useCountdown";

describe("calculateCountdown", () => {
  it("calculates elapsed UTC time across a DST transition", () => {
    const now = Date.parse("2024-03-10T06:30:00.000Z");
    const target = Date.parse("2024-03-10T07:30:00.000Z");

    expect(calculateCountdown(target, now)).toEqual({
      days: 0,
      hours: 1,
      minutes: 0,
      seconds: 0,
      isExpired: false,
      totalSeconds: 3600,
    });
  });

  it("returns a zeroed expired countdown for past targets", () => {
    const now = Date.parse("2026-08-25T12:00:00.000Z");

    expect(calculateCountdown("2026-08-25T11:59:59.000Z", now)).toEqual({
      days: 0,
      hours: 0,
      minutes: 0,
      seconds: 0,
      isExpired: true,
      totalSeconds: 0,
    });
  });

  it("handles invalid dates and large ranges without non-finite fields", () => {
    const now = Date.parse("2026-08-25T12:00:00.000Z");
    const countdown = calculateCountdown("not-a-date", now);

    expect(countdown).toEqual({
      days: 0,
      hours: 0,
      minutes: 0,
      seconds: 0,
      isExpired: true,
      totalSeconds: 0,
    });

    expect(calculateCountdown("9999-12-31T23:59:59.000Z", now)).toMatchObject({
      isExpired: false,
      days: expect.any(Number),
      totalSeconds: expect.any(Number),
    });
  });
});

describe("useCountdown accessibility", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("exposes the remaining time to assistive tech", () => {
    const target = Date.parse("2026-01-01T00:05:30.000Z");
    const { result } = renderHook(() => useCountdown(target));

    expect(result.current.ariaLabel).toContain("5 minutes");
    expect(result.current.ariaLabel).toContain("30 seconds");
    expect(result.current.accessibleLabel).toBe(result.current.ariaLabel);

    act(() => {
      vi.advanceTimersByTime(30000);
    });

    expect(result.current.ariaLabel).toContain("5 minutes");
    expect(result.current.ariaLabel).toContain("0 seconds");
  });

  it("throttles announcements instead of announcing every second", () => {
    const target = Date.parse("2026-01-01T00:02:00.000Z");
    const { result } = renderHook(() => useCountdown(target));
    const initial = result.current.announcement;

    expect(initial).toBe("2 minutes remaining");

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(result.current.announcement).toBe(initial);

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(result.current.announcement).toBe(initial);

    act(() => {
      vi.advanceTimersByTime(58000);
    });
    expect(result.current.announcement).toBe("1 minute remaining");
  });

  it("announces clearly when the timer reaches zero", () => {
    const target = Date.parse("2026-01-01T00:00:10.000Z");
    const { result } = renderHook(() => useCountdown(target));

    expect(result.current.announcement).toBe("10 seconds remaining");

    act(() => {
      vi.advanceTimersByTime(10000);
    });

    expect(result.current.isExpired).toBe(true);
    expect(result.current.announcement).toBe("Timer expired");
    expect(result.current.ariaLabel).toBe("Timer expired");
  });
});
