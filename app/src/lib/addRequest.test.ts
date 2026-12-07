import { PAIRING } from '@manatee/core';
import { describe, expect, it } from 'vitest';
import { ML_DSA_REQUEST_PREFIX, requestFitsQr } from './addRequest';

describe('add request text', () => {
  it('knows version 2 by core’s prefix', () => {
    expect(ML_DSA_REQUEST_PREFIX).toBe(PAIRING.requestPrefixMlDsa);
    expect(requestFitsQr(`${PAIRING.requestPrefix}abc`)).toBe(true);
    expect(requestFitsQr(`${PAIRING.requestPrefixMlDsa}abc`)).toBe(false);
  });
});
