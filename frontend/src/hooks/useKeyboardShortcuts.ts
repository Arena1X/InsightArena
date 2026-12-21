import {
  useEffect,
  useCallback,
  useRef,
  useSyncExternalStore,
  type RefObject,
} from "react";

export interface KeyboardShortcut {
  key: string;
  description: string;
  action: () => void;
  modifiers?: {
    ctrl?: boolean;
    shift?: boolean;
    alt?: boolean;
    meta?: boolean;
  };
}

/** Public read-only view of a shortcut stored in the registry. */
export interface RegisteredShortcut {
  key: string;
  description: string;
  modifiers?: KeyboardShortcut["modifiers"];
  scope?: string;
}

interface UseKeyboardShortcutsOptions {
  shortcuts: KeyboardShortcut[];
  enabled?: boolean;
  /**
   * Scope the shortcuts belong to. Scoped shortcuts fire only while the scope is
   * active (its hook is enabled). Scopes pushed later are topmost and win on conflict.
   * Omit for global shortcuts, which are active whenever the hook is enabled.
   */
  scope?: string;
  /**
   * Marks this registration as a fallback (lowest priority). Useful for global
   * defaults such as the `?` help overlay so page-specific shortcuts always win.
   */
  fallback?: boolean;
  /**
   * Optional container ref to scope shortcuts to a specific DOM subtree.
   * When provided, shortcuts will not fire if focus is on an element outside
   * this container (focus on `document.body` / `document.documentElement` is allowed).
   */
  containerRef?: RefObject<HTMLElement | null>;
}

interface Registration {
  scope?: string;
  fallback?: boolean;
  shortcutsRef: { current: KeyboardShortcut[] };
}

// Enabled hook instances, and the scoped ones in push order (last = topmost).
const registrations = new Set<Registration>();
const scopeStack: Registration[] = [];
const registryListeners = new Set<() => void>();
const EMPTY_SHORTCUTS: RegisteredShortcut[] = [];
let cachedSnapshot: RegisteredShortcut[] = EMPTY_SHORTCUTS;
let cachedSignature = "";
// Guards against several hook instances firing for the same keydown event.
let handledEvent: KeyboardEvent | null = null;

function shortcutIdentity(s: Pick<KeyboardShortcut, "key" | "modifiers">): string {
  const m = s.modifiers;
  return `${s.key.toLowerCase()}\0${m?.ctrl ? 1 : 0}${m?.shift ? 1 : 0}${m?.alt ? 1 : 0}${m?.meta ? 1 : 0}`;
}

function computeSnapshot(): RegisteredShortcut[] {
  const seen = new Set<string>();
  const result: RegisteredShortcut[] = [];

  // Order: active scopes (topmost first), global registrations, fallback registrations.
  const ordered: Registration[] = [];
  for (let i = scopeStack.length - 1; i >= 0; i--) {
    ordered.push(scopeStack[i]);
  }
  const globals: Registration[] = [];
  const fallbacks: Registration[] = [];
  for (const reg of registrations) {
    if (reg.scope !== undefined) continue;
    if (reg.fallback) fallbacks.push(reg);
    else globals.push(reg);
  }
  ordered.push(...globals, ...fallbacks);

  for (const reg of ordered) {
    for (const s of reg.shortcutsRef.current) {
      const id = shortcutIdentity(s);
      if (seen.has(id)) continue;
      seen.add(id);
      result.push({
        key: s.key,
        description: s.description,
        modifiers: s.modifiers,
        scope: reg.scope,
      });
    }
  }

  return result;
}

function buildSignature(list: RegisteredShortcut[]): string {
  return list
    .map((s) => `${s.scope ?? ""}\0${s.description}\0${shortcutIdentity(s)}`)
    .join("\n");
}

function notifyRegistryListeners() {
  const next = computeSnapshot();
  const nextSignature = buildSignature(next);
  if (nextSignature === cachedSignature) return;
  cachedSignature = nextSignature;
  cachedSnapshot = next.length === 0 ? EMPTY_SHORTCUTS : next;
  for (const listener of registryListeners) {
    listener();
  }
}

function subscribeToRegistry(listener: () => void): () => void {
  registryListeners.add(listener);
  return () => {
    registryListeners.delete(listener);
  };
}

/** Returns a stable snapshot of all currently active registered shortcuts. */
export function getRegisteredShortcuts(): RegisteredShortcut[] {
  return cachedSnapshot;
}

/** Subscribes to the live keyboard shortcuts registry so UI stays in sync. */
export function useRegisteredShortcuts(): RegisteredShortcut[] {
  return useSyncExternalStore(
    subscribeToRegistry,
    getRegisteredShortcuts,
    () => EMPTY_SHORTCUTS,
  );
}

function matchesEvent(s: KeyboardShortcut, event: KeyboardEvent): boolean {
  const keyMatches = s.key.toLowerCase() === event.key.toLowerCase();
  const ctrlMatches = s.modifiers?.ctrl ? event.ctrlKey || event.metaKey : !event.ctrlKey && !event.metaKey;
  const isShiftedSymbol = s.key.length === 1 && s.key === "?" && s.modifiers?.shift === undefined;
  const shiftMatches = s.modifiers?.shift
    ? event.shiftKey
    : isShiftedSymbol
      ? true
      : !event.shiftKey;
  const altMatches = s.modifiers?.alt ? event.altKey : !event.altKey;
  const metaMatches = s.modifiers?.meta ? event.metaKey : true; // Meta is optional unless explicitly required

  return keyMatches && ctrlMatches && shiftMatches && altMatches && metaMatches;
}

// Picks the winning shortcut across all enabled hooks: topmost active scope first, then global, then fallback.
function findWinner(event: KeyboardEvent) {
  let winner: { registration: Registration; shortcut: KeyboardShortcut } | undefined;
  let winnerRank = -3;

  for (const registration of Array.from(registrations)) {
    const rank =
      registration.scope !== undefined
        ? scopeStack.indexOf(registration)
        : registration.fallback
          ? -2
          : -1;
    if (registration.scope !== undefined && rank < 0) continue; // scope not active

    const shortcut = registration.shortcutsRef.current.find((s) => matchesEvent(s, event));
    if (shortcut && rank > winnerRank) {
      winner = { registration, shortcut };
      winnerRank = rank;
    }
  }

  return winner;
}

/**
 * Hook for managing keyboard shortcuts with input field suppression.
 * Shortcuts will not fire when user is typing in input, textarea, or contenteditable elements.
 */
export function useKeyboardShortcuts({
  shortcuts,
  enabled = true,
  scope,
  fallback = false,
  containerRef,
}: UseKeyboardShortcutsOptions) {
  const shortcutsRef = useRef(shortcuts);

  // Update ref when shortcuts change and notify registry subscribers
  useEffect(() => {
    shortcutsRef.current = shortcuts;
    notifyRegistryListeners();
  }, [shortcuts]);

  const isInputElement = useCallback((element: EventTarget | null): boolean => {
    if (!element || !(element instanceof HTMLElement)) {
      return false;
    }

    const tagName = element.tagName.toLowerCase();
    const isContentEditable =
      element.isContentEditable ||
      element.contentEditable === "true" ||
      Boolean(element.closest?.('[contenteditable="true"]'));

    return (
      tagName === "input" ||
      tagName === "textarea" ||
      tagName === "select" ||
      isContentEditable
    );
  }, []);

  useEffect(() => {
    if (!enabled) return;

    const registration: Registration = { scope, fallback, shortcutsRef };
    registrations.add(registration);
    if (scope !== undefined) scopeStack.push(registration);
    notifyRegistryListeners();

    const handleKeyDown = (event: KeyboardEvent) => {
      // Suppress shortcuts during IME composition or when typing in input fields
      if (
        handledEvent === event ||
        event.isComposing ||
        isInputElement(event.target) ||
        isInputElement(document.activeElement)
      ) {
        return;
      }

      // When containerRef is supplied, ignore shortcuts if focus is explicitly on another element outside the container
      if (containerRef?.current) {
        const active = document.activeElement;
        if (
          active &&
          active !== document.body &&
          active !== document.documentElement &&
          !containerRef.current.contains(active)
        ) {
          return;
        }
      }

      const winner = findWinner(event);
      if (!winner || winner.registration !== registration) return;

      handledEvent = event;
      event.preventDefault();
      winner.shortcut.action();
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      registrations.delete(registration);
      const index = scopeStack.indexOf(registration);
      if (index !== -1) scopeStack.splice(index, 1);
      notifyRegistryListeners();
    };
  }, [enabled, scope, fallback, containerRef, isInputElement]);

  return { shortcuts: shortcutsRef.current };
}
