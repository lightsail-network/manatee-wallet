/**
 * What the core accepts from outside is no looser than
 * what the network accepts, and what the network may hold never breaks it.
 */
import { describe, expect, it } from 'vitest';
import { ed25519 } from '@noble/curves/ed25519.js';
import {
  type ContextRule,
  type RulePage,
  type ScVal,
  ascii,
  checkAssertion,
  contextRuleFromScVal,
  contextRuleTypeToScVal,
  scvStruct,
  scvVec,
  scvVoid,
  ed25519Verify,
  encodeAddRequest,
  expectStruct,
  isEd25519PublicKey,
  rulesFromPages,
  scAddressToStrKey,
  scvU32,
} from '../src/index.ts';
import { base64urlnopad } from '@scure/base';
import { SOFT_ORIGIN, SOFT_RP_ID, SoftAuthenticator } from '../testing/soft-authenticator.ts';

/** The identity point and a point of order 2 (both small order), in their canonical encodings. */
const IDENTITY = new Uint8Array([1, ...new Uint8Array(31)]);
const ORDER_2 = (() => {
  const b = new Uint8Array(32).fill(0xff);
  b[0] = 0xec;
  b[31] = 0x7f;
  return b;
})();

describe('Ed25519', () => {
  it('refuses small-order public keys as signers', () => {
    expect(isEd25519PublicKey(IDENTITY)).toBe(false);
    expect(isEd25519PublicKey(ORDER_2)).toBe(false);
    expect(isEd25519PublicKey(ed25519.getPublicKey(new Uint8Array(32).fill(3)))).toBe(true);
  });

  it('verifies strictly: a small-order key with a trivial signature proves nothing', () => {
    // R = identity, S = 0 satisfies the cofactored equation for the identity key on any message.
    const trivial = new Uint8Array([...IDENTITY, ...new Uint8Array(32)]);
    expect(ed25519Verify(trivial, ascii('any message'), IDENTITY)).toBe(false);
    const sk = new Uint8Array(32).fill(9);
    const sig = ed25519.sign(ascii('m'), sk);
    expect(ed25519Verify(sig, ascii('m'), ed25519.getPublicKey(sk))).toBe(true);
  });
});

describe('rule pages', () => {
  const rule = (id: number): ContextRule => ({
    id,
    contextType: { type: 'Default' },
    name: `r${id}`,
    signers: [],
    signerIds: [],
    policies: [],
    policyIds: [],
    validUntil: null,
  });
  const page = (ids: number[], nextId: number, endId: number): RulePage => ({ rules: ids.map(rule), nextId, endId });

  it('reads pages that chain', () => {
    expect(rulesFromPages([{ startId: 0, page: page([0, 1], 2, 4) }, { startId: 2, page: page([3], 4, 4) }]).map((r) => r.id)).toEqual([0, 1, 3]);
  });

  it('refuses pages that hide rules or repeat them', () => {
    // end_id shrinks on the last page: rules after it would go unseen.
    expect(() => rulesFromPages([{ startId: 0, page: page([0], 2, 9) }, { startId: 2, page: page([2], 3, 3) }])).toThrow();
    // A page that does not move forward.
    expect(() => rulesFromPages([{ startId: 0, page: page([], 0, 5) }, { startId: 0, page: page([0], 5, 5) }])).toThrow();
    // next_id beyond end_id.
    expect(() => rulesFromPages([{ startId: 0, page: page([0], 6, 5) }])).toThrow();
    // Rules out of order within a page.
    expect(() => rulesFromPages([{ startId: 0, page: page([1, 0], 2, 2) }])).toThrow();
    expect(() => rulesFromPages([{ startId: 0, page: page([0, 0], 2, 2) }])).toThrow();
    // No pages at all is not an empty account.
    expect(() => rulesFromPages([])).toThrow();
  });
});

describe('rule names', () => {
  it('reads a name that is not UTF-8 instead of failing the whole account', () => {
    const bad = scvStruct({
      context_type: contextRuleTypeToScVal({ type: 'Default' }),
      id: scvU32(1),
      name: { type: 'string', value: new Uint8Array([0x61, 0xff, 0x62]) },
      policies: scvVec([]),
      policy_ids: scvVec([]),
      signer_ids: scvVec([]),
      signers: scvVec([]),
      valid_until: scvVoid,
    });
    expect(contextRuleFromScVal(bad).name).toBe('a�b');
  });
});

describe('clientDataJSON', () => {
  const auth = new SoftAuthenticator({ secretKey: new Uint8Array(32).fill(7), credentialId: new Uint8Array(20).fill(0xc1) });
  const challenge = new Uint8Array(32).fill(5);
  const json = (text: string) => new TextEncoder().encode(text);
  const check = (clientDataJSON: Uint8Array) =>
    checkAssertion({ authenticatorData: auth.assert(challenge).authenticatorData, clientDataJSON, challenge, origin: SOFT_ORIGIN, rpId: SOFT_RP_ID });
  const c = base64urlnopad.encode(challenge);

  it('accepts what a browser writes', () => {
    expect(check(json(`{"type":"webauthn.get","challenge":"${c}","origin":"${SOFT_ORIGIN}","crossOrigin":false}`)).ok).toBe(true);
  });

  it('refuses duplicate keys, escapes and a top origin', () => {
    expect(check(json(`{"type":"webauthn.create","type":"webauthn.get","challenge":"${c}","origin":"${SOFT_ORIGIN}"}`)).ok).toBe(false);
    const escaped = `\\u00${c.charCodeAt(0).toString(16)}${c.slice(1)}`;
    expect(check(json(`{"type":"webauthn.get","challenge":"${escaped}","origin":"${SOFT_ORIGIN}"}`)).ok).toBe(false);
    expect(check(json(`{"type":"webauthn.get","challenge":"${c}","origin":"${SOFT_ORIGIN}","topOrigin":"https://evil.example"}`)).ok).toBe(false);
  });
});

describe('small things', () => {
  it('builds structs with any field name', () => {
    const v: ScVal = { type: 'map', value: [{ key: { type: 'symbol', value: 'constructor' }, val: scvU32(1) }] };
    expect(expectStruct(v, ['constructor'] as const, 'x').constructor).toEqual(scvU32(1));
  });

  it('refuses a credential id an add request cannot carry', () => {
    const r = {
      publicKey: { algorithm: 'P-256' as const, bytes: new Uint8Array(65) },
      hardeningKeyHash: new Uint8Array(32),
      feePublicKey: new Uint8Array(32),
      credentialId: new Uint8Array(300),
      authenticatorData: new Uint8Array(37),
      clientDataJSON: new Uint8Array(10),
      signature: new Uint8Array(64),
    };
    expect(() => encodeAddRequest(r)).toThrow();
  });

  it('refuses an address of the wrong length', () => {
    expect(() => scAddressToStrKey({ type: 'contract', contractId: new Uint8Array(31) })).toThrow();
  });
});
