import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useRead } from './useRead';
import { NetworkUnavailable } from '../wallet/errors';

let visibility: DocumentVisibilityState = 'visible';

function setVisibility(state: DocumentVisibilityState) {
  visibility = state;
  document.dispatchEvent(new Event('visibilitychange'));
}

/** Lets pending promises settle under fake timers. */
async function settle() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  visibility = 'visible';
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('useRead with a live refresh', () => {
  const never = () => false;

  it('shows the initial value immediately and keeps polling incoming funds after a failed first refresh', async () => {
    const load = vi.fn<() => Promise<number>>().mockRejectedValueOnce(new NetworkUnavailable()).mockResolvedValue(2);
    const { result } = renderHook(() => useRead(load, [], { initial: 1, pollMs: 10, keepPolling: (n) => n === 1, refreshMs: 15_000 }));
    expect(result.current.read).toEqual({ state: 'ready', value: 1 });
    await settle();
    expect(result.current.value).toBe(1);
    await advance(10);
    expect(result.current.value).toBe(2);
    await advance(14_999);
    expect(load).toHaveBeenCalledTimes(2);
    await advance(1);
    expect(load).toHaveBeenCalledTimes(3);
  });

  it('reads again every refreshMs while the page is visible', async () => {
    let n = 0;
    const load = vi.fn(async () => ++n);
    const { result } = renderHook(() => useRead(load, [], { pollMs: 10, keepPolling: never, refreshMs: 15_000 }));
    await settle();
    expect(result.current.value).toBe(1);
    await advance(14_999);
    expect(load).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(load).toHaveBeenCalledTimes(2);
    expect(result.current.value).toBe(2);
    await advance(15_000);
    expect(load).toHaveBeenCalledTimes(3);
  });

  it('reads nothing while hidden, and at once when the page shows again', async () => {
    const load = vi.fn(async () => 1);
    renderHook(() => useRead(load, [], { pollMs: 10, keepPolling: never, refreshMs: 15_000 }));
    await settle();
    expect(load).toHaveBeenCalledTimes(1);
    act(() => setVisibility('hidden'));
    await advance(120_000);
    expect(load).toHaveBeenCalledTimes(1);
    act(() => setVisibility('visible'));
    await settle();
    expect(load).toHaveBeenCalledTimes(2);
    // And the refresh carries on from there.
    await advance(15_000);
    expect(load).toHaveBeenCalledTimes(3);
  });

  it('keeps the last value when a refresh fails for the network, and tries again later', async () => {
    let fail = false;
    const load = vi.fn(async () => {
      if (fail) throw new NetworkUnavailable();
      return 7;
    });
    const { result } = renderHook(() => useRead(load, [], { pollMs: 10, keepPolling: never, refreshMs: 15_000 }));
    await settle();
    fail = true;
    await advance(15_000);
    expect(load).toHaveBeenCalledTimes(2);
    expect(result.current.read).toEqual({ state: 'ready', value: 7 });
    fail = false;
    await advance(15_000);
    expect(load).toHaveBeenCalledTimes(3);
    expect(result.current.read).toEqual({ state: 'ready', value: 7 });
  });

  it('still shows the network problem when the first read fails', async () => {
    const load = vi.fn(async (): Promise<number> => {
      throw new NetworkUnavailable();
    });
    const { result } = renderHook(() => useRead(load, [], { pollMs: 10, keepPolling: never, refreshMs: 15_000 }));
    await settle();
    expect(result.current.read).toEqual({ state: 'unavailable' });
    // Nothing more until "Try again".
    await advance(60_000);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('follows something moving in while hidden, but not the live refresh', async () => {
    let incoming = true;
    const load = vi.fn(async () => incoming);
    renderHook(() => useRead(load, [], { pollMs: 10_000, keepPolling: (moving: boolean) => moving, refreshMs: 15_000 }));
    await settle();
    act(() => setVisibility('hidden'));
    await advance(10_000);
    expect(load).toHaveBeenCalledTimes(2);
    incoming = false;
    await advance(10_000);
    expect(load).toHaveBeenCalledTimes(3);
    // Done moving, and hidden: nothing more.
    await advance(120_000);
    expect(load).toHaveBeenCalledTimes(3);
  });

  it('without refreshMs, reads once and listens to nothing', async () => {
    const add = vi.spyOn(document, 'addEventListener');
    const load = vi.fn(async () => 1);
    renderHook(() => useRead(load, [], { pollMs: 10, keepPolling: never }));
    await settle();
    await advance(120_000);
    act(() => setVisibility('visible'));
    await settle();
    expect(load).toHaveBeenCalledTimes(1);
    expect(add.mock.calls.some(([type]) => type === 'visibilitychange')).toBe(false);
  });

  it('with a fresh initial value, waits refreshMs before the first read, and reads at once when asked to', async () => {
    const load = vi.fn(async () => 2);
    const { result } = renderHook(() => useRead(load, [], { initial: 1, initialIsFresh: true, refreshMs: 15_000 }), { reactStrictMode: true });
    await advance(14_999);
    expect(load).not.toHaveBeenCalled();
    expect(result.current.read).toEqual({ state: 'ready', value: 1 });
    await advance(1);
    expect(load).toHaveBeenCalledTimes(1);
    expect(result.current.value).toBe(2);
    act(() => result.current.retry());
    await settle();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('reads nothing while paused, drops what was on its way, and reads at once afterwards', async () => {
    let answer!: (n: number) => void;
    const load = vi.fn(() => new Promise<number>((resolve) => { answer = resolve; }));
    const { result, rerender } = renderHook(({ paused }) => useRead(load, [], { initial: 1, initialIsFresh: true, refreshMs: 15_000, paused }), { initialProps: { paused: false } });
    await advance(15_000);
    expect(load).toHaveBeenCalledTimes(1);
    rerender({ paused: true });
    await act(async () => answer(2));
    expect(result.current.value).toBe(1);
    await advance(60_000);
    act(() => setVisibility('visible'));
    await settle();
    expect(load).toHaveBeenCalledTimes(1);
    rerender({ paused: false });
    expect(load).toHaveBeenCalledTimes(2);
    await act(async () => answer(3));
    expect(result.current.value).toBe(3);
  });

  it('stops when the screen goes away', async () => {
    const load = vi.fn(async () => 1);
    const { unmount } = renderHook(() => useRead(load, [], { pollMs: 10, keepPolling: never, refreshMs: 15_000 }));
    await settle();
    unmount();
    await advance(60_000);
    act(() => setVisibility('visible'));
    await settle();
    expect(load).toHaveBeenCalledTimes(1);
  });
});
