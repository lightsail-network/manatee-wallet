import { describe, expect, it } from 'vitest';
import { Address, xdr } from '@stellar/stellar-sdk/base';
import {
  type ContextRule,
  type Op,
  type ScVal,
  type Signer,
  ManateeError,
  authPayload,
  batchArgs,
  bytesToHex,
  constructorArgs,
  contextRuleFromScVal,
  contextRuleTypeFromScVal,
  contextRuleTypeToScVal,
  decodeScVal,
  encodeAccountAddress,
  encodeContractAddress,
  encodeScVal,
  expectStruct,
  expectType,
  opFromScVal,
  opToScVal,
  opsFromScVal,
  opsToScVal,
  rulePageFromScVal,
  scvAddress,
  scvBytes,
  scvEnum,
  scvMap,
  scvString,
  scvStruct,
  scvSymbol,
  scvU32,
  scvVec,
  scvVoid,
  signerFromScVal,
  signerToScVal,
} from '../src/index.ts';

const C = (b: number) => encodeContractAddress(new Uint8Array(32).fill(b));
const G = (b: number) => encodeAccountAddress(new Uint8Array(32).fill(b));
const sdk = (v: ScVal) => xdr.ScVal.fromXDR(encodeScVal(v));
const hex = (v: ScVal) => bytesToHex(encodeScVal(v));

const ext = (verifier: number, keyData: number[]): Signer => ({
  type: 'External',
  verifier: C(verifier),
  keyData: new Uint8Array(keyData),
});

const ALL_OPS: Op[] = [
  {
    op: 'AddRule',
    contextType: { type: 'Default' },
    name: 'manatee#01',
    validUntil: null,
    signers: [ext(0x44, [4, 1, 2])],
    policies: [
      { policy: C(0x66), param: scvU32(1) },
      { policy: C(0x55), param: scvStruct({ threshold: scvU32(2) }) },
    ],
  },
  {
    op: 'AddRule',
    contextType: { type: 'CallContract', contract: C(9) },
    name: 'x',
    validUntil: 500,
    signers: [{ type: 'Delegated', address: G(1) }],
    policies: [],
  },
  { op: 'RemoveRule', ruleId: 3 },
  { op: 'AddSigner', ruleId: 1, signer: ext(0x33, [7]) },
  { op: 'RemoveSigner', ruleId: 1, signerId: 4 },
  { op: 'AddPolicies', ruleId: 2, policies: [{ policy: C(0x55), param: scvVoid }] },
  { op: 'RemovePolicy', ruleId: 2, policyId: 0 },
  { op: 'RenameRule', ruleId: 0, name: 'phone' },
  { op: 'SetValidUntil', ruleId: 2, validUntil: null },
  { op: 'SetValidUntil', ruleId: 2, validUntil: 77 },
  { op: 'Call', contract: C(0x11), fn: 'register', args: [scvBytes(new Uint8Array(32)), scvAddress(C(2))] },
  { op: 'Upgrade', wasmHash: new Uint8Array(32).fill(0xee) },
];

describe('section 9 encodings', () => {
  it('encode enums as [symbol, ...fields] and structs as sorted maps', () => {
    expect(hex(signerToScVal(ext(0x44, [1, 2])))).toBe(
      hex(scvVec([scvSymbol('External'), scvAddress(C(0x44)), scvBytes(new Uint8Array([1, 2]))])),
    );
    expect(hex(opToScVal({ op: 'RemoveRule', ruleId: 1 }))).toBe(
      hex(scvVec([scvSymbol('RemoveRule'), scvU32(1)])),
    );
    expect(hex(contextRuleTypeToScVal({ type: 'Default' }))).toBe(hex(scvVec([scvSymbol('Default')])));
    // The SDK reads the same bytes back as the same shape.
    const parsed = sdk(signerToScVal(ext(0x44, [1, 2])));
    if (parsed.type !== 'scvVec' || !parsed.vec) throw new Error('Expected a signer vector');
    expect(parsed.vec.map((x) => x.type)).toEqual(['scvSymbol', 'scvAddress', 'scvBytes']);
    expect(Address.fromScVal(parsed.vec[1]!).toString()).toBe(C(0x44));
  });

  it('round-trip every operation', () => {
    for (const op of ALL_OPS) {
      const back = opFromScVal(decodeScVal(encodeScVal(opToScVal(op))));
      expect(hex(opToScVal(back))).toBe(hex(opToScVal(op)));
    }
    expect(opsFromScVal(opsToScVal(ALL_OPS)).map((o) => hex(opToScVal(o)))).toEqual(
      ALL_OPS.map((o) => hex(opToScVal(o))),
    );
  });

  it('sort policy maps by address', () => {
    const add = opToScVal(ALL_OPS[0]!);
    const map = expectType((add.type === 'vec' ? add.value! : [])[5]!, 'map', 'policies').value!;
    expect(
      map.map((e) =>
        e.key.type === 'address' && e.key.value.type === 'contract' ? e.key.value.contractId[0] : 0,
      ),
    ).toEqual([0x55, 0x66]);
  });

  it('round-trip every context rule type', () => {
    for (const t of [
      { type: 'Default' },
      { type: 'CallContract', contract: C(1) },
      { type: 'CreateContract', wasmHash: new Uint8Array(32).fill(2) },
      { type: 'CreateContractExternalRef', owner: C(3), tag: 'v1' },
    ] as const) {
      expect(contextRuleTypeFromScVal(decodeScVal(encodeScVal(contextRuleTypeToScVal(t))))).toEqual(t);
    }
  });

  it('build the batch and constructor arguments', () => {
    const [ops, keeper] = batchArgs([{ op: 'RemoveRule', ruleId: 1 }], 2);
    expect(hex(keeper)).toBe(hex(scvU32(2)));
    expect(opsFromScVal(ops)).toEqual([{ op: 'RemoveRule', ruleId: 1 }]);
    const ctor = constructorArgs([]);
    expect(ctor).toHaveLength(1);
    expect(hex(ctor[0])).toBe(hex(scvVec([])));
  });

  it('enforce the limits', () => {
    const many = Array.from({ length: 33 }, (): Op => ({ op: 'RemoveRule', ruleId: 1 }));
    expect(() => opsToScVal(many)).toThrow(ManateeError);
    expect(() => opsToScVal(many.slice(1))).not.toThrow();
    expect(() => opToScVal({ op: 'RenameRule', ruleId: 0, name: 'a'.repeat(21) })).toThrow(ManateeError);
    expect(() => opToScVal({ op: 'RenameRule', ruleId: 0, name: 'é'.repeat(10) })).not.toThrow(); // 20 bytes
    expect(() => opToScVal({ op: 'RenameRule', ruleId: 0, name: 'é'.repeat(11) })).toThrow(ManateeError);
    expect(() => signerToScVal(ext(1, new Array(257).fill(0)))).toThrow(ManateeError);
    expect(() => opToScVal({ op: 'Call', contract: C(1), fn: 'bad-name', args: [] })).toThrow(ManateeError);
  });
});

describe('Map<Signer, Bytes> order', () => {
  it('sorts by variant name, then verifier, then key_data', () => {
    const signers: Signer[] = [
      ext(0x44, [1]),
      ext(0x33, [9, 9]),
      ext(0x33, [9]),
      ext(0x33, [1, 0xff]),
      { type: 'Delegated', address: C(0x99) },
    ];
    const payload = authPayload(
      [0],
      signers.map((signer) => ({ signer, sigData: new Uint8Array([1]) })),
    );
    const map = expectType(
      expectStruct(payload, ['context_rule_ids', 'signers'] as const, 'p').signers,
      'map',
      'signers',
    ).value!;
    expect(map.map((e) => signerFromScVal(e.key))).toEqual([
      { type: 'Delegated', address: C(0x99) },
      ext(0x33, [1, 0xff]),
      ext(0x33, [9]),
      ext(0x33, [9, 9]),
      ext(0x44, [1]),
    ]);
  });

  it('sorts a G verifier before a C verifier (address type first)', () => {
    const payload = authPayload(
      [0],
      [
        {
          signer: { type: 'External', verifier: C(0x01), keyData: new Uint8Array([1]) },
          sigData: new Uint8Array(),
        },
        {
          signer: { type: 'External', verifier: G(0xff), keyData: new Uint8Array([1]) },
          sigData: new Uint8Array(),
        },
      ],
    );
    const map = expectType(
      expectStruct(payload, ['context_rule_ids', 'signers'] as const, 'p').signers,
      'map',
      's',
    ).value!;
    expect(map.map((e) => (signerFromScVal(e.key) as { verifier: string }).verifier)).toEqual([
      G(0xff),
      C(0x01),
    ]);
  });
});

describe('strict decoders', () => {
  const rule: ContextRule = {
    id: 4,
    contextType: { type: 'Default' },
    name: 'manatee#02',
    signers: [ext(0x44, [4])],
    signerIds: [7],
    policies: [C(0x55)],
    policyIds: [1],
    validUntil: 99,
  };
  const ruleScVal = (overrides: Record<string, ScVal> = {}, drop?: string): ScVal => {
    const fields: Record<string, ScVal> = {
      context_type: contextRuleTypeToScVal(rule.contextType),
      id: scvU32(rule.id),
      name: scvString(rule.name),
      policies: scvVec(rule.policies.map((p) => scvAddress(p))),
      policy_ids: scvVec(rule.policyIds.map(scvU32)),
      signer_ids: scvVec(rule.signerIds.map(scvU32)),
      signers: scvVec(rule.signers.map(signerToScVal)),
      valid_until: scvU32(99),
      ...overrides,
    };
    if (drop !== undefined) delete fields[drop];
    return scvStruct(fields);
  };

  it('decode a ContextRule and a RulePage', () => {
    expect(contextRuleFromScVal(ruleScVal())).toEqual(rule);
    expect(contextRuleFromScVal(ruleScVal({ valid_until: scvVoid })).validUntil).toBeNull();
    const page = rulePageFromScVal(
      scvStruct({ rules: scvVec([ruleScVal()]), next_id: scvU32(5), end_id: scvU32(9) }),
    );
    expect(page).toEqual({ rules: [rule], nextId: 5, endId: 9 });
  });

  it('decode what the SDK encodes for the same struct', () => {
    const field = (k: string, v: xdr.ScVal) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(k), val: v });
    // Written by hand in sorted key order, as the contract emits it.
    const sdkRule = xdr.ScVal.scvMap([
      field('context_type', xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Default')])),
      field('id', xdr.ScVal.scvU32(4)),
      field('name', xdr.ScVal.scvString('manatee#02')),
      field('policies', xdr.ScVal.scvVec([Address.fromString(C(0x55)).toScVal()])),
      field('policy_ids', xdr.ScVal.scvVec([xdr.ScVal.scvU32(1)])),
      field('signer_ids', xdr.ScVal.scvVec([xdr.ScVal.scvU32(7)])),
      field(
        'signers',
        xdr.ScVal.scvVec([
          xdr.ScVal.scvVec([
            xdr.ScVal.scvSymbol('External'),
            Address.fromString(C(0x44)).toScVal(),
            xdr.ScVal.scvBytes(Uint8Array.of(4)),
          ]),
        ]),
      ),
      field('valid_until', xdr.ScVal.scvU32(99)),
    ]);
    expect(contextRuleFromScVal(decodeScVal(sdkRule.toXDR()))).toEqual(rule);
    expect(hex(ruleScVal())).toBe(bytesToHex(sdkRule.toXDR()));
  });

  it('reject missing, extra and mistyped fields', () => {
    const bad = (v: ScVal) => expect(() => contextRuleFromScVal(v)).toThrow(ManateeError);
    bad(ruleScVal({}, 'name'));
    bad(ruleScVal({ extra: scvU32(1) }));
    bad(ruleScVal({ id: scvString('4') }));
    bad(ruleScVal({ valid_until: scvString('x') }));
    bad(ruleScVal({ signer_ids: scvVec([]) })); // length differs from signers
    bad(ruleScVal({ policy_ids: scvVec([]) }));
    bad(ruleScVal({ context_type: scvEnum('Sometimes') }));
    bad(ruleScVal({ context_type: scvEnum('Default', scvU32(1)) }));
    bad(ruleScVal({ context_type: scvEnum('CreateContract', scvBytes(new Uint8Array(31))) }));
    bad(ruleScVal({ signers: scvVec([scvEnum('External', scvAddress(C(1)))]) }));
    bad(ruleScVal({ signers: scvVec([scvEnum('Passkey', scvAddress(C(1)), scvBytes(new Uint8Array(1)))]) }));
    bad(scvVec([]));
    bad(scvMap([{ key: scvString('id'), val: scvU32(1) }]));
    expect(() => rulePageFromScVal(scvStruct({ rules: scvVec([]), next_id: scvU32(1) }))).toThrow(
      ManateeError,
    );
  });

  it('reject unknown operations and wrong arities', () => {
    const bad = (v: ScVal) => expect(() => opFromScVal(v)).toThrow(ManateeError);
    bad(scvEnum('Transfer', scvU32(1)));
    bad(scvEnum('RemoveRule'));
    bad(scvEnum('RemoveRule', scvU32(1), scvU32(2)));
    bad(scvEnum('Upgrade', scvBytes(new Uint8Array(31))));
    bad(
      scvEnum('AddRule', scvEnum('Default'), scvString('a'), scvVoid, scvVec([]), {
        type: 'map',
        value: null,
      }),
    );
  });

  it('reject a policy map out of order or with a key twice', () => {
    const bad = (v: ScVal) => expect(() => opFromScVal(v)).toThrow(/policies/);
    const [p1, p2] = [scvAddress(encodeContractAddress(new Uint8Array(32).fill(1))), scvAddress(encodeContractAddress(new Uint8Array(32).fill(2)))];
    bad(scvEnum('AddPolicies', scvU32(0), { type: 'map', value: [{ key: p2, val: scvVoid }, { key: p1, val: scvVoid }] }));
    bad(scvEnum('AddPolicies', scvU32(0), { type: 'map', value: [{ key: p1, val: scvVoid }, { key: p1, val: scvVoid }] }));
    expect(opFromScVal(scvEnum('AddPolicies', scvU32(0), { type: 'map', value: [{ key: p1, val: scvVoid }, { key: p2, val: scvVoid }] }))).toMatchObject({ op: 'AddPolicies' });
  });
});

describe('batch results', () => {
  it('types each result by its operation', async () => {
    const { batchResults } = await import('../src/index.ts');
    const ops: Op[] = [
      ALL_OPS[0]!,
      { op: 'AddSigner', ruleId: 1, signer: ext(1, [1]) },
      {
        op: 'AddPolicies',
        ruleId: 1,
        policies: [
          { policy: C(5), param: scvVoid },
          { policy: C(6), param: scvVoid },
        ],
      },
      { op: 'Call', contract: C(1), fn: 'f', args: [] },
      { op: 'RemoveRule', ruleId: 1 },
      { op: 'RenameRule', ruleId: 1, name: 'x' },
    ];
    const result = scvVec([
      scvU32(4),
      scvU32(9),
      scvVec([scvU32(2), scvU32(3)]),
      scvString('hi'),
      scvVoid,
      scvVoid,
    ]);
    expect(batchResults(ops, decodeScVal(encodeScVal(result)))).toEqual([
      { op: 'AddRule', ruleId: 4 },
      { op: 'AddSigner', signerId: 9 },
      { op: 'AddPolicies', policyIds: [2, 3] },
      { op: 'Call', value: scvString('hi') },
      { op: 'RemoveRule' },
      { op: 'RenameRule' },
    ]);
    const bad = (r: ScVal, o: Op[] = ops) => expect(() => batchResults(o, r)).toThrow(ManateeError);
    bad(scvVec([scvU32(4)])); // wrong count
    bad(scvVec([scvVoid, scvU32(9), scvVec([scvU32(2), scvU32(3)]), scvVoid, scvVoid, scvVoid])); // AddRule not u32
    bad(scvVec([scvU32(4), scvU32(9), scvVec([scvU32(2)]), scvVoid, scvVoid, scvVoid])); // one policy id missing
    bad(scvVec([scvU32(4), scvU32(9), scvVec([scvU32(2), scvU32(3)]), scvVoid, scvU32(1), scvVoid])); // RemoveRule not void
    bad(scvU32(1), []);
    expect(batchResults([], scvVec([]))).toEqual([]);
  });

  it('reads the results recorded in contracts.json', async () => {
    const { batchResults, opsFromScVal, hexToBytes } = await import('../src/index.ts');
    const { readFileSync } = await import('node:fs');
    const v = JSON.parse(
      readFileSync(new URL('../../../spec/vectors/contracts.json', import.meta.url), 'utf8'),
    ) as {
      calls: { args_xdr_hex: string[]; result_xdr_hex?: string }[];
    };
    const replace = v.calls[5]!;
    const results = batchResults(
      opsFromScVal(decodeScVal(hexToBytes(replace.args_xdr_hex[0]!))),
      decodeScVal(hexToBytes(replace.result_xdr_hex!)),
    );
    expect(results).toEqual([
      { op: 'AddRule', ruleId: 3 },
      { op: 'Call', value: scvVoid },
      { op: 'RemoveRule' },
    ]);
  });
});
