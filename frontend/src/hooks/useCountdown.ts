import { useState, useEffect, useMemo, useRef } from "react";

const MILLISECONDS_PER_SECOND = 1000;
const SECONDS_PER_MINUTE = 60;
const MINUTES_PER_HOUR = 60;
const HOURS_PER_DAY = 24;

const EMPTY_COUNTDOWN: CountdownTime = {
  days: 0,
  hours: 0,
  minutes: 0,
  seconds: 0,
  isExpired: true,
  totalSeconds: 0,
};

export interface CountdownTime {
  days: number;
  hours: number;
  minutes: number;
  seconds: number;
  isExpired: boolean;
  totalSeconds: number;
}

export interface CountdownResult extends CountdownTime {
  /** Display label, e.g. "2d 5h". */
  label: string;
  /** Remaining milliseconds until the target. */
  remainingMs: number;
  /** Screen-reader friendly label with the remaining time. */
  ariaLabel: string;
  /** Alias of ariaLabel for callers that prefer this name. */
  accessibleLabel: string;
  /** Throttled live-region announcement, updated at thresholds and at zero. */
  announcement: string;
}

function getTargetEpochMilliseconds(
  targetDate: string | Date | number,
): number {
  if (typeof targetDate === "number") {
    return targetDate;
  }

  return typeof targetDate === "string"
    ? Date.parse(targetDate)
    : targetDate.getTime();
}

/** Calculate a countdown using only UTC epoch timestamps. */
export function calculateCountdown(
  targetDate: string | Date | number,
  now = Date.now(),
): CountdownTime {
  const target = getTargetEpochMilliseconds(targetDate);
  const difference = target - now;

  if (!Number.isFinite(difference) || difference <= 0) {
    return EMPTY_COUNTDOWN;
  }

  const totalSeconds = Math.floor(difference / MILLISECONDS_PER_SECOND);
  const secondsPerHour = SECONDS_PER_MINUTE * MINUTES_PER_HOUR;
  const secondsPerDay = secondsPerHour * HOURS_PER_DAY;

  return {
    days: Math.floor(totalSeconds / secondsPerDay),
    hours: Math.floor((totalSeconds % secondsPerDay) / secondsPerHour),
    minutes: Math.floor((totalSeconds % secondsPerHour) / SECONDS_PER_MINUTE),
    seconds: totalSeconds % SECONDS_PER_MINUTE,
    isExpired: false,
    totalSeconds,
  };
}

function pluralize(value: number, unit: string): string {
  return `${value} ${unit}${value === 1 ? "" : "s"}`;
}

/** Build the accessible label for a countdown time. */
export function formatAccessibleCountdown(time: CountdownTime): string {
  if (time.isExpired || time.totalSeconds <= 0) {
    return "Timer expired";
  }

  const parts: string[] = [];
  if (time.days > 0) parts.push(pluralize(time.days, "day"));
  if (time.hours > 0) parts.push(pluralize(time.hours, "hour"));
  if (time.minutes > 0) parts.push(pluralize(time.minutes, "minute"));
  if (time.days === 0 && time.hours === 0) {
    parts.push(pluralize(time.seconds, "second"));
  }

  return `Time remaining: ${parts.join(", ")}`;
}

/**
 * Threshold bucket for live-region announcements.
 * The announcement only changes when this bucket changes, so assistive tech
 * is not spammed every second.
 */
function getAnnouncementBucket(time: CountdownTime): string {
  if (time.isExpired || time.totalSeconds <= 0) return "expired";
  if (time.totalSeconds > 86400) {
    return `days:${Math.ceil(time.totalSeconds / 86400)}`;
  }
  if (time.totalSeconds > 3600) {
    return `hours:${Math.ceil(time.totalSeconds / 3600)}`;
  }
  if (time.totalSeconds >= 60) {
    return `minutes:${Math.ceil(time.totalSeconds / 60)}`;
  }
  if (time.totalSeconds > 30) return "seconds:60";
  if (time.totalSeconds > 15) return "seconds:30";
  if (time.totalSeconds > 10) return "seconds:15";
  if (time.totalSeconds > 5) return "seconds:10";
  return "seconds:5";
}

function getAnnouncementForBucket(bucket: string): string {
  if (bucket === "expired") return "Timer expired";

  const [unit, value] = bucket.split(":");
  const amount = Number(value);

  if (unit === "days") return `${pluralize(amount, "day")} remaining`;
  if (unit === "hours") return `${pluralize(amount, "hour")} remaining`;
  if (unit === "minutes") return `${pluralize(amount, "minute")} remaining`;
  if (unit === "seconds") {
    if (amount === 60) return "Less than a minute remaining";
    return `${pluralize(amount, "second")} remaining`;
  }

  return "";
}

/**
 * Hook to calculate countdown time from a target date.
 * Avoids unnecessary re-renders by only updating when the time actually changes.
 * Returns isExpired=true when target date has passed.
 *
 * When `frozen` is true (e.g. the market has resolved), the countdown stops
 * ticking and is pinned to the expired state so the UI can render a stable
 * "Resolved" view instead of a live timer.
 */
export function useCountdown(
  targetDate: string | Date | number,
  frozen: boolean | { frozen?: boolean } = false,
): CountdownResult {
  const isFrozen =
    typeof frozen === "boolean" ? frozen : Boolean(frozen?.frozen);

  const [time, setTime] = useState<CountdownTime>(() =>
    isFrozen ? EMPTY_COUNTDOWN : calculateCountdown(targetDate),
  );
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (isFrozen) {
      setTime(EMPTY_COUNTDOWN);
      setNow(Date.now());
      return;
    }

    const calculateTime = () => {
      const current = Date.now();
      setNow(current);
      setTime(calculateCountdown(targetDate, current));
    };

    calculateTime();

    const interval = setInterval(calculateTime, 1000);

    return () => clearInterval(interval);
  }, [targetDate, isFrozen]);

  const bucket = getAnnouncementBucket(time);
  const bucketRef = useRef(bucket);
  const [announcement, setAnnouncement] = useState(() =>
    getAnnouncementForBucket(bucket),
  );

  useEffect(() => {
    if (bucketRef.current === bucket) return;
    bucketRef.current = bucket;
    setAnnouncement(getAnnouncementForBucket(bucket));
  }, [bucket]);

  const ariaLabel = formatAccessibleCountdown(time);

  const result = useMemo<CountdownResult>(() => {
    const targetMs = getTargetEpochMilliseconds(targetDate);
    const remainingMs = Number.isFinite(targetMs)
      ? Math.max(0, targetMs - now)
      : 0;

    return {
      ...time,
      label: formatCountdown(time),
      remainingMs,
      ariaLabel,
      accessibleLabel: ariaLabel,
      announcement,
    };
  }, [time, targetDate, now, ariaLabel, announcement]);

  return result;
}

/**
 * Format countdown time to a display string.
 * If expired, returns "Event Started" or "Event Locked".
 */
export function formatCountdown(time: CountdownTime, expired?: string): string {
  if (time.isExpired) {
    return expired || "Event Started";
  }

  if (time.days > 0) {
    return `${time.days}d ${time.hours}h`;
  }

  if (time.hours > 0) {
    return `${time.hours}h ${time.minutes}m`;
  }

  if (time.minutes > 0) {
    return `${time.minutes}m ${time.seconds}s`;
  }

  return `${time.seconds}s`;
}
