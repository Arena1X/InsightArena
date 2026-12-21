"use client";

import { useMemo, useState } from "react";
import KeyboardShortcutsHelp from "@/component/trading/KeyboardShortcutsHelp";
import { useKeyboardShortcuts } from "@/hooks/useKeyboardShortcuts";

/**
 * Global `?`-triggered help overlay that reads directly from the
 * `useKeyboardShortcuts` registry so listed shortcuts always stay in sync.
 */
export function KeyboardShortcutsOverlay() {
  const [isOpen, setIsOpen] = useState(false);

  const shortcuts = useMemo(
    () => [
      {
        key: "?",
        description: "Show keyboard shortcuts",
        action: () => setIsOpen((prev) => !prev),
      },
    ],
    [],
  );

  useKeyboardShortcuts({
    shortcuts,
    enabled: true,
    fallback: true,
  });

  return (
    <KeyboardShortcutsHelp
      isOpen={isOpen}
      onClose={() => setIsOpen(false)}
    />
  );
}
