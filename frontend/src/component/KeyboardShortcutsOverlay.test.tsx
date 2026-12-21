import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { KeyboardShortcutsOverlay } from "./KeyboardShortcutsOverlay";
import { useKeyboardShortcuts } from "@/hooks/useKeyboardShortcuts";

function RegisteredShortcuts({
  shortcuts,
  enabled = true,
  scope,
}: {
  shortcuts: Parameters<typeof useKeyboardShortcuts>[0]["shortcuts"];
  enabled?: boolean;
  scope?: string;
}) {
  useKeyboardShortcuts({ shortcuts, enabled, scope });
  return null;
}

describe("KeyboardShortcutsOverlay (#2343)", () => {
  it("opens the overlay when '?' is pressed", async () => {
    render(<KeyboardShortcutsOverlay />);

    expect(
      screen.queryByTestId("keyboard-shortcuts-overlay"),
    ).not.toBeInTheDocument();

    fireEvent.keyDown(window, { key: "?", shiftKey: true });

    const dialog = await screen.findByRole("dialog");
    expect(dialog).toBeInTheDocument();
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(screen.getByText("Keyboard Shortcuts")).toBeInTheDocument();
  });

  it("lists shortcuts directly from the live registry and stays in sync", async () => {
    const firstBatch = [
      { key: "k", description: "Open quick search", action: vi.fn() },
      {
        key: "n",
        description: "Create market",
        modifiers: { ctrl: true },
        action: vi.fn(),
      },
    ];
    const secondBatch = [
      ...firstBatch,
      { key: "g", description: "Go to markets", action: vi.fn() },
    ];

    const { rerender } = render(
      <>
        <RegisteredShortcuts shortcuts={firstBatch} />
        <KeyboardShortcutsOverlay />
      </>,
    );

    fireEvent.keyDown(window, { key: "?" });

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Open quick search")).toBeInTheDocument();
    expect(within(dialog).getByText("Create market")).toBeInTheDocument();
    expect(within(dialog).getByText("Ctrl + N")).toBeInTheDocument();
    expect(
      within(dialog).getByText("Show keyboard shortcuts"),
    ).toBeInTheDocument();
    expect(
      within(dialog).queryByText("Go to markets"),
    ).not.toBeInTheDocument();

    // Update registered shortcuts -> overlay updates automatically
    rerender(
      <>
        <RegisteredShortcuts shortcuts={secondBatch} />
        <KeyboardShortcutsOverlay />
      </>,
    );

    await waitFor(() => {
      expect(within(dialog).getByText("Go to markets")).toBeInTheDocument();
    });

    // Unmount registered shortcuts -> removed from overlay list
    rerender(<KeyboardShortcutsOverlay />);

    await waitFor(() => {
      expect(
        within(dialog).queryByText("Open quick search"),
      ).not.toBeInTheDocument();
      expect(
        within(dialog).queryByText("Go to markets"),
      ).not.toBeInTheDocument();
    });
  });

  it("closes on Escape and restores focus to the element focused before opening", async () => {
    render(
      <>
        <button type="button">Trigger button</button>
        <KeyboardShortcutsOverlay />
      </>,
    );

    const trigger = screen.getByRole("button", { name: "Trigger button" });
    trigger.focus();
    expect(trigger).toHaveFocus();

    fireEvent.keyDown(window, { key: "?" });

    const closeButton = await screen.findByRole("button", {
      name: /close keyboard shortcuts help/i,
    });
    await waitFor(() => {
      expect(closeButton).toHaveFocus();
    });

    // Tab stays trapped inside the dialog (wraps on the single close button)
    fireEvent.keyDown(document, { key: "Tab" });
    expect(closeButton).toHaveFocus();
    fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
    expect(closeButton).toHaveFocus();

    // Escape closes and restores focus to the trigger button
    fireEvent.keyDown(document, { key: "Escape" });

    await waitFor(() => {
      expect(
        screen.queryByTestId("keyboard-shortcuts-overlay"),
      ).not.toBeInTheDocument();
    });
    await waitFor(() => {
      expect(trigger).toHaveFocus();
    });
  });

  it("yields to a page-level '?' shortcut instead of opening a duplicate overlay", () => {
    const pageHelpAction = vi.fn();
    render(
      <>
        <KeyboardShortcutsOverlay />
        <RegisteredShortcuts
          shortcuts={[
            { key: "?", description: "Page help", action: pageHelpAction },
          ]}
        />
      </>,
    );

    fireEvent.keyDown(window, { key: "?" });

    expect(pageHelpAction).toHaveBeenCalledTimes(1);
    expect(
      screen.queryByTestId("keyboard-shortcuts-overlay"),
    ).not.toBeInTheDocument();
  });
});
