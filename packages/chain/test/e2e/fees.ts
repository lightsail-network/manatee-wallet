/**
 * Collects the fee each kind of transaction was charged on the local network.
 * With FEES_OUT set, appends one JSON line per transaction to that file.
 */
import { appendFileSync } from 'node:fs';
import { base64Decode } from '@manatee/core';
import { xdr } from '@stellar/stellar-sdk/base';
import type { PreparedCall } from '../../src/index.ts';

export const fees = {
  record(kind: string, feeCharged: bigint, prepared?: PreparedCall): void {
    let instructions: number | null = null;
    if (prepared?.record.sorobanData) {
      instructions = xdr.SorobanTransactionData.fromXDR(prepared.record.sorobanData, 'base64').resources.instructions;
    }
    const authBytes = prepared ? prepared.signedEntries.reduce((n, e) => n + base64Decode(e).length, 0) : null;
    const line = {
      kind,
      feeCharged: feeCharged.toString(),
      resourceFee: prepared ? prepared.resourceFee.toString() : null,
      instructions,
      authBytes,
      restoredEntries: prepared?.restore?.entries ?? 0,
      restoreEstimate: prepared?.restore?.estimatedFee?.toString() ?? null,
    };
    const out = process.env['FEES_OUT'];
    if (out) appendFileSync(out, JSON.stringify(line) + '\n');
  },
};
