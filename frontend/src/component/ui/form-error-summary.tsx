"use client";

import { useEffect, useId, useMemo, useRef, type RefObject } from "react";
import { AlertCircle } from "lucide-react";
import type { FormErrorSummaryItem } from "@/hooks/useFormValidation";

export interface FormErrorSummaryProps {
  /**
   * Active errors to display. Accepts either the structured `errorSummary`
   * array from `useFormValidation` or a plain `field -> message` record.
   */
  errors: FormErrorSummaryItem[] | Record<string, string | undefined>;
  /** Whether the summary should be shown (e.g. `submitAttempted`). Defaults to true. */
  visible?: boolean;
  /**
   * Incrementing counter (e.g. `submitCount` from `useFormValidation`).
   * Whenever this changes while visible with errors, focus moves to the summary.
   */
  focusTrigger?: number;
  /** Optional external ref (e.g. `errorSummaryRef` from `useFormValidation`). */
  summaryRef?: RefObject<HTMLDivElement | null>;
  /** Custom heading text. Defaults to an error-count heading. */
  title?: string;
  /** Optional field labels used when `errors` is passed as a plain record. */
  fieldLabels?: Record<string, string>;
  /** Optional DOM element IDs used when `errors` is passed as a plain record. */
  fieldIds?: Record<string, string>;
  /** Optional callback when a summary item is activated; defaults to focusing the field. */
  onItemClick?: (field: string) => void;
  className?: string;
}

function defaultFocusField(id: string, field: string): void {
  if (typeof document === "undefined") return;
  const escapedField =
    typeof CSS !== "undefined" && typeof CSS.escape === "function"
      ? CSS.escape(field)
      : field.replace(/["\\]/g, "\\$&");
  const element =
    document.getElementById(id) ??
    document.querySelector<HTMLElement>(`[name="${escapedField}"]`);
  if (element) {
    element.focus();
    if (typeof element.scrollIntoView === "function") {
      element.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }
}

export function FormErrorSummary({
  errors,
  visible = true,
  focusTrigger,
  summaryRef,
  title,
  fieldLabels = {},
  fieldIds = {},
  onItemClick,
  className = "",
}: FormErrorSummaryProps) {
  const headingId = useId();
  const internalRef = useRef<HTMLDivElement | null>(null);
  const activeRef = summaryRef ?? internalRef;

  const items = useMemo<FormErrorSummaryItem[]>(() => {
    if (Array.isArray(errors)) {
      return errors.filter((item) => Boolean(item.message));
    }
    return Object.entries(errors)
      .filter(([, message]) => Boolean(message))
      .map(([field, message]) => ({
        field,
        id: fieldIds[field] ?? field,
        label: fieldLabels[field],
        message: message as string,
      }));
  }, [errors, fieldIds, fieldLabels]);

  useEffect(() => {
    if (visible && items.length > 0 && focusTrigger && focusTrigger > 0) {
      activeRef.current?.focus();
    }
  }, [visible, items.length, focusTrigger, activeRef]);

  if (!visible || items.length === 0) {
    return null;
  }

  const heading =
    title ??
    `Please fix the following ${items.length === 1 ? "error" : `${items.length} errors`}:`;

  return (
    <div
      ref={activeRef}
      role="alert"
      aria-labelledby={headingId}
      tabIndex={-1}
      className={`rounded-xl border border-rose-500/40 bg-rose-500/10 p-4 text-sm text-rose-200 outline-none focus:ring-2 focus:ring-rose-400/60 ${className}`}
    >
      <div className="flex items-start gap-2.5">
        <AlertCircle
          className="mt-0.5 h-4 w-4 flex-shrink-0 text-rose-400"
          aria-hidden="true"
        />
        <div className="min-w-0 flex-1">
          <h2 id={headingId} className="font-semibold text-rose-100">
            {heading}
          </h2>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            {items.map((item) => (
              <li key={item.field}>
                <a
                  href={`#${item.id}`}
                  onClick={(event) => {
                    event.preventDefault();
                    if (onItemClick) {
                      onItemClick(item.field);
                    } else {
                      defaultFocusField(item.id, item.field);
                    }
                  }}
                  className="underline decoration-rose-400/60 underline-offset-2 transition hover:text-white focus:outline-none focus:ring-2 focus:ring-rose-400/60 rounded"
                >
                  {item.label ? `${item.label}: ${item.message}` : item.message}
                </a>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}
