import { renderHook, act } from '@testing-library/react';
import { ReactNode } from 'react';
import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  MAX_VISIBLE_TOASTS,
  TOAST_DEDUP_WINDOW_MS,
  ToastProvider,
  useToast,
} from '../ToastContext';

function wrapper({ children }: { children: ReactNode }) {
  return <ToastProvider>{children}</ToastProvider>;
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('Toast dedup', () => {
  it('deduplicates identical messages within the window', () => {
    const { result } = renderHook(() => useToast(), { wrapper });

    let id1 = '';
    let id2 = 'unset';
    act(() => {
      id1 = result.current.show({ description: 'Error occurred' });
    });
    act(() => {
      id2 = result.current.show({ description: 'Error occurred' });
    });

    expect(id1).toBeTruthy();
    expect(id2).toBe('');
    expect(result.current.toasts).toHaveLength(1);
  });

  it('coalesces duplicate active messages even after the dedup window', () => {
    const { result } = renderHook(() => useToast(), { wrapper });

    let id1 = '';
    let id2 = 'unset';
    act(() => {
      id1 = result.current.show({ description: 'Persistent error', duration: 5000 });
    });
    act(() => vi.advanceTimersByTime(4000));
    act(() => {
      id2 = result.current.show({ description: 'Persistent error', duration: 5000 });
    });

    expect(id1).toBeTruthy();
    expect(id2).toBe('');
    expect(result.current.toasts).toHaveLength(1);
  });

  it('allows identical messages after the dedup window once dismissed', () => {
    const { result } = renderHook(() => useToast(), { wrapper });

    let id1 = '';
    act(() => {
      id1 = result.current.show({ description: 'Error occurred' });
    });
    act(() => result.current.dismiss(id1));
    act(() => vi.advanceTimersByTime(4000));
    let id2 = '';
    act(() => {
      id2 = result.current.show({ description: 'Error occurred' });
    });

    expect(id2).toBeTruthy();
    expect(result.current.toasts).toHaveLength(1);
  });
});

describe('Toast cap and queue', () => {
  it('caps visible toasts at five and queues the rest', () => {
    const { result } = renderHook(() => useToast(), { wrapper });

    const ids: string[] = [];
    for (let i = 0; i < 7; i++) {
      act(() => {
        ids.push(result.current.show({ description: `Toast ${i}` }));
      });
    }

    expect(result.current.toasts).toHaveLength(5);
    expect(ids.every(Boolean)).toBe(true);
    expect(result.current.toasts.map((toast) => toast.description)).toEqual([
      'Toast 0',
      'Toast 1',
      'Toast 2',
      'Toast 3',
      'Toast 4',
    ]);
  });

  it('promotes queued toasts as visible ones dismiss', () => {
    const { result } = renderHook(() => useToast(), { wrapper });
    let firstId = '';

    act(() => {
      firstId = result.current.show({ description: 'First toast', duration: 1000 });
      for (let i = 1; i < 6; i++) {
        result.current.show({ description: `Toast ${i}`, duration: 5000 });
      }
    });

    expect(result.current.toasts).toHaveLength(5);
    expect(result.current.toasts.some((t) => t.description === 'Toast 5')).toBe(false);

    act(() => result.current.dismiss(firstId));

    expect(result.current.toasts).toHaveLength(5);
    expect(result.current.toasts.at(-1)?.description).toBe('Toast 5');

    // Auto-dismiss promotes queued toasts too
    act(() => {
      result.current.show({ description: 'Toast 6', duration: 2000 });
    });
    expect(result.current.toasts).toHaveLength(5);

    act(() => vi.advanceTimersByTime(5000));
    expect(result.current.toasts).toHaveLength(1);
    expect(result.current.toasts[0].description).toBe('Toast 6');
  });
});

describe('Toast de-duplication and stacking limit (#2345)', () => {
  it('collapses identical toasts fired within the window into one', () => {
    const { result } = renderHook(() => useToast(), { wrapper });

    act(() => {
      for (let i = 0; i < 10; i++) {
        result.current.error('Network error');
      }
    });

    expect(result.current.toasts).toHaveLength(1);
    expect(result.current.toasts[0].description).toBe('Network error');
    expect(result.current.toasts[0].count).toBe(10);
  });

  it('does not collapse toasts that differ by variant or title', () => {
    const { result } = renderHook(() => useToast(), { wrapper });

    act(() => {
      result.current.error('Saved');
      result.current.success('Saved');
      result.current.success('Saved', { title: 'Profile' });
    });

    expect(result.current.toasts).toHaveLength(3);
  });

  it('drops an identical toast re-fired within the window after the first was dismissed', () => {
    const { result } = renderHook(() => useToast(), { wrapper });

    let id = '';
    act(() => {
      id = result.current.show({ description: 'Copied' });
    });
    act(() => result.current.dismiss(id));
    act(() => vi.advanceTimersByTime(TOAST_DEDUP_WINDOW_MS - 1));

    let id2 = 'unset';
    act(() => {
      id2 = result.current.show({ description: 'Copied' });
    });

    expect(id2).toBe('');
    expect(result.current.toasts).toHaveLength(0);
  });

  it('never shows more visible toasts than the cap', () => {
    const { result } = renderHook(() => useToast(), { wrapper });

    for (let i = 0; i < 20; i++) {
      act(() => {
        result.current.show({ description: `Message ${i}`, duration: 0 });
      });
      expect(result.current.toasts.length).toBeLessThanOrEqual(MAX_VISIBLE_TOASTS);
    }

    expect(result.current.toasts).toHaveLength(MAX_VISIBLE_TOASTS);
  });

  it('respects a custom maxVisible cap', () => {
    const customWrapper = ({ children }: { children: ReactNode }) => (
      <ToastProvider maxVisible={2}>{children}</ToastProvider>
    );
    const { result } = renderHook(() => useToast(), { wrapper: customWrapper });

    act(() => {
      for (let i = 0; i < 4; i++) {
        result.current.show({ description: `Item ${i}`, duration: 0 });
      }
    });

    expect(result.current.toasts.map((t) => t.description)).toEqual(['Item 0', 'Item 1']);
  });

  it('shows overflow toasts in FIFO order as room frees', () => {
    const { result } = renderHook(() => useToast(), { wrapper });

    const ids: string[] = [];
    act(() => {
      for (let i = 0; i < MAX_VISIBLE_TOASTS + 2; i++) {
        ids.push(result.current.show({ description: `Queued ${i}`, duration: 0 }));
      }
    });

    expect(result.current.toasts.map((t) => t.description)).not.toContain('Queued 5');

    act(() => result.current.dismiss(ids[0]));
    expect(result.current.toasts).toHaveLength(MAX_VISIBLE_TOASTS);
    expect(result.current.toasts.at(-1)?.description).toBe('Queued 5');

    act(() => result.current.dismiss(ids[1]));
    expect(result.current.toasts.at(-1)?.description).toBe('Queued 6');

    // Dismissing a still-queued toast removes it without promoting anything.
    act(() => result.current.dismiss(ids[2]));
    expect(result.current.toasts).toHaveLength(MAX_VISIBLE_TOASTS - 1);
  });

  it('collapses a duplicate into a queued toast instead of queueing it twice', () => {
    const { result } = renderHook(() => useToast(), { wrapper });

    const ids: string[] = [];
    act(() => {
      for (let i = 0; i < MAX_VISIBLE_TOASTS; i++) {
        ids.push(result.current.show({ description: `Visible ${i}`, duration: 0 }));
      }
      result.current.show({ description: 'Overflow', duration: 0 });
      result.current.show({ description: 'Overflow', duration: 0 });
    });

    act(() => result.current.dismiss(ids[0]));
    act(() => result.current.dismiss(ids[1]));

    const overflow = result.current.toasts.filter((t) => t.description === 'Overflow');
    expect(overflow).toHaveLength(1);
    expect(overflow[0].count).toBe(2);
    expect(result.current.toasts).toHaveLength(MAX_VISIBLE_TOASTS - 1);
  });
});

describe('Toast dismissal', () => {
  it('auto-dismisses after the configured timeout', () => {
    const { result } = renderHook(() => useToast(), { wrapper });
    act(() => {
      result.current.show({ description: 'Temporary toast', duration: 1000 });
    });

    expect(result.current.toasts).toHaveLength(1);

    act(() => vi.advanceTimersByTime(999));
    expect(result.current.toasts).toHaveLength(1);

    act(() => vi.advanceTimersByTime(1));
    expect(result.current.toasts).toHaveLength(0);
  });

  it('shows and dismisses a single toast normally', () => {
    const { result } = renderHook(() => useToast(), { wrapper });
    let id = '';

    act(() => {
      id = result.current.show({ description: 'One toast', duration: 0 });
    });

    expect(result.current.toasts).toHaveLength(1);
    expect(result.current.toasts[0].description).toBe('One toast');

    act(() => result.current.dismiss(id));

    expect(result.current.toasts).toHaveLength(0);
  });
});
