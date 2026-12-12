import { describe, expect, it } from 'vitest';
import { FEE_RULES, type BalanceRead } from '@manatee/chain';
import { relayIdle } from './relay';

describe('when a Relay account can move receipts into the wallet', () => {
  const latestLedger = 1000;
  const cutoff = latestLedger - FEE_RULES.relayWait;
  const line = (lastModified: number, balance = 1n) => ({ lastModified, balance, authorized: true, room: 100n });
  const idle: BalanceRead = {
    account: null, tokens: new Map(), latestLedger, accountModified: cutoff,
    lines: new Map([['USDC', line(cutoff)], ['EURC', line(cutoff - 1)]]),
  };

  it('waits for the full 24 ledgers on every device and requires a known modification ledger', () => {
    expect(relayIdle(idle)).toBe(true);
    expect(relayIdle({ ...idle, accountModified: cutoff + 1 })).toBe(false);
    expect(relayIdle({ ...idle, accountModified: undefined })).toBe(false);
    expect(relayIdle({ ...idle, lines: new Map([...idle.lines, ['AQUA', line(cutoff + 1)]]) })).toBe(false);
  });

  it('lets its own batch continue after emptying one asset but stops on another deposit', () => {
    const moved = latestLedger - 2;
    const next = { ...idle, accountModified: moved, lines: new Map([['USDC', line(moved, 0n)], ['EURC', line(cutoff)]]) };
    expect(relayIdle(next, moved)).toBe(true);
    expect(relayIdle({ ...next, accountModified: moved + 1 }, moved)).toBe(false);
    next.lines.set('USDC', line(moved + 1));
    expect(relayIdle(next, moved)).toBe(false);
  });
});
