import { describe, expect, it } from 'vitest';
import { createDeviceStore, memoryBackend } from './DeviceStore';
import { SignedSwaps } from './SignedSwaps';

const KEY = 'manatee-wallet:testnet:signedSwaps';
const on = (backend = memoryBackend()) => new SignedSwaps(createDeviceStore(backend, 'testnet'));
const blocked = (stored: Record<string, string> = {}) => ({ ...memoryBackend(stored), set: () => { throw new Error('blocked'); } });

describe('the last swap signed', () => {
  it('is each wallet’s own, the latest only, and there after a reload', async () => {
    const backend = memoryBackend();
    const swaps = on(backend);
    expect(swaps.last('A')).toBeNull();
    await swaps.remember('A', { nonce: 1n, expirationLedger: 1024 });
    await swaps.remember('B', { nonce: 0x7fffffffffffffffn, expirationLedger: 1025 });
    await swaps.remember('A', { nonce: 1n, expirationLedger: 1034 });
    expect(JSON.parse(backend.get(KEY)!)).toMatchObject({
      data: [
        { walletAddress: 'B', nonce: '9223372036854775807', expirationLedger: 1025 },
        { walletAddress: 'A', nonce: '1', expirationLedger: 1034 },
      ],
    });
    const next = on(backend);
    expect(next.last('A')).toEqual({ nonce: 1n, expirationLedger: 1034 });
    expect(next.last('B')).toEqual({ nonce: 0x7fffffffffffffffn, expirationLedger: 1025 });
    expect(next.last('C')).toBeNull();
  });

  it('is forgotten by its nonce, and leaves nothing stored when it was the only one', async () => {
    const backend = memoryBackend();
    const swaps = on(backend);
    await swaps.remember('A', { nonce: 1n, expirationLedger: 1024 });
    await swaps.remember('B', { nonce: 1n, expirationLedger: 1024 });
    swaps.forget('A', 2n);
    expect(swaps.last('A')).not.toBeNull();
    swaps.forget('A', 1n);
    expect([swaps.last('A'), swaps.last('B')]).toEqual([null, { nonce: 1n, expirationLedger: 1024 }]);
    swaps.forget('B', 1n);
    expect(backend.get(KEY)).toBeNull();
  });

  it('is kept for the visit where storage is blocked, before one stored earlier', async () => {
    const swaps = on(blocked({ [KEY]: JSON.stringify({ v: 2, data: [{ walletAddress: 'A', nonce: '1', expirationLedger: 1024 }] }) }));
    await swaps.remember('A', { nonce: 2n, expirationLedger: 1030 });
    expect(swaps.last('A')).toEqual({ nonce: 2n, expirationLedger: 1030 });
    swaps.forget('A', 2n);
    expect(swaps.last('A')).toEqual({ nonce: 1n, expirationLedger: 1024 });
  });
});
