import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { prepareUploadWasm } from '../../src/index.ts';
import { cfg } from './env.ts';
import { confirm, theExchange } from './kit.ts';

const ACCOUNT_WASM = new URL('../../../../contracts/target/wasm32v1-none/release/manatee_account.wasm', import.meta.url);

/** The same code with a custom section added: another hash, the same behaviour. */
function withCustomSection(wasm: Uint8Array, note: string): Uint8Array {
  const name = new TextEncoder().encode('note');
  const data = new TextEncoder().encode(note);
  const body = [name.length, ...name, ...data];
  if (body.length > 127) throw new Error('keep the note short');
  return Uint8Array.from([...wasm, 0, body.length, ...body]);
}

describe('installing contract code', () => {
  it('uploads a variant of the account code', async () => {
    const ex = await theExchange();
    const wasm = withCustomSection(new Uint8Array(readFileSync(ACCOUNT_WASM)), `test ${Date.now()}`);
    const record = await prepareUploadWasm(cfg, { feePayer: ex.payer, wasm });
    expect(record.sorobanData).not.toBeNull();
    await confirm(record, ex.payer);
  });
});
