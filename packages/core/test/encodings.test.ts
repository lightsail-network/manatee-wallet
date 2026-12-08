import { describe, expect, it } from 'vitest';
import { p256 } from '@noble/curves/nist.js';
import { Address, Asset, Keypair, StrKey, hash, nativeToScVal, xdr } from '@stellar/stellar-base';
import {
  stellarAssetContractId,
  classicAssetXdr,
  ManateeError,
  NETWORK_PASSPHRASE,
  buildMlDsaKeyData,
  buildPasskeyKeyData,
  buildUserId,
  contractIdFromDeployer,
  decodeAccountAddress,
  decodeAddress,
  decodeContractAddress,
  encodeAccountAddress,
  encodeContractAddress,
  mlDsaKeyPairFromSeed,
  networkId,
  parseMlDsaKeyData,
  parsePasskeyKeyData,
  parseUserId,
  scAddressXdr,
  scValAddressXdr,
  scValVecXdr,
} from '../src/index.ts';

const bytes = (n: number, start = 0) => Uint8Array.from({ length: n }, (_, i) => (start + i) & 0xff);
const u8 = (b: Buffer | Uint8Array) => new Uint8Array(b);

function expectCode(fn: () => unknown, code: ManateeError['code']) {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(ManateeError);
    expect((e as ManateeError).code).toBe(code);
    return;
  }
  expect.unreachable('expected a ManateeError');
}

describe('strkey', () => {
  it('matches the Stellar SDK', () => {
    for (const seed of [0, 1, 0x80, 0xff]) {
      const key = bytes(32, seed);
      expect(encodeAccountAddress(key)).toBe(StrKey.encodeEd25519PublicKey(Buffer.from(key)));
      expect(encodeContractAddress(key)).toBe(StrKey.encodeContract(Buffer.from(key)));
      expect(decodeAccountAddress(encodeAccountAddress(key))).toEqual(key);
      expect(decodeContractAddress(encodeContractAddress(key))).toEqual(key);
    }
  });

  it('decodes either kind', () => {
    const key = bytes(32, 7);
    expect(decodeAddress(encodeAccountAddress(key))).toEqual({ type: 'account', publicKey: key });
    expect(decodeAddress(encodeContractAddress(key))).toEqual({ type: 'contract', contractId: key });
  });

  it('rejects malformed addresses', () => {
    const g = encodeAccountAddress(bytes(32));
    const c = encodeContractAddress(bytes(32));
    expectCode(() => decodeAccountAddress(c), 'invalid-address');
    expectCode(() => decodeContractAddress(g), 'invalid-address');
    expectCode(() => decodeAccountAddress(g.slice(0, -1)), 'invalid-address');
    expectCode(
      () => decodeAccountAddress(`${g.slice(0, -1)}${g.endsWith('A') ? 'B' : 'A'}`),
      'invalid-address',
    );
    expectCode(() => decodeAccountAddress(g.toLowerCase()), 'invalid-address');
    expectCode(() => decodeAddress('M' + g.slice(1)), 'invalid-address');
    expectCode(() => decodeAddress(StrKey.encodeMed25519PublicKey(Buffer.alloc(40))), 'invalid-address');
    expectCode(() => encodeAccountAddress(bytes(31)), 'invalid-length');
  });
});

describe('xdr', () => {
  it('encodes addresses like the Stellar SDK', () => {
    for (const address of [encodeContractAddress(bytes(32, 3)), encodeAccountAddress(bytes(32, 9))]) {
      const sdk = Address.fromString(address);
      expect(scAddressXdr(address)).toEqual(u8(sdk.toScAddress().toXDR()));
      expect(scValAddressXdr(address)).toEqual(u8(sdk.toScVal().toXDR()));
    }
    expect(scValAddressXdr(encodeContractAddress(bytes(32)))).toHaveLength(40);
    expect(scValAddressXdr(encodeAccountAddress(bytes(32)))).toHaveLength(44);
  });

  it('encodes a vec of SCVals like the Stellar SDK', () => {
    const items = [
      nativeToScVal(7, { type: 'u32' }),
      nativeToScVal('hi', { type: 'string' }),
      xdr.ScVal.scvVoid(),
    ];
    expect(scValVecXdr(items.map((v) => u8(v.toXDR())))).toEqual(u8(xdr.ScVal.scvVec(items).toXDR()));
    expect(scValVecXdr([])).toEqual(u8(xdr.ScVal.scvVec([]).toXDR()));
    expectCode(() => scValVecXdr([new Uint8Array(3)]), 'invalid-length');
    expectCode(() => scValVecXdr([new Uint8Array(0)]), 'invalid-length');
  });

  it('derives contract ids like the Stellar SDK', () => {
    const deployer = encodeContractAddress(bytes(32, 0x40));
    const salt = bytes(32, 0x99);
    for (const passphrase of Object.values(NETWORK_PASSPHRASE)) {
      expect(networkId(passphrase)).toEqual(u8(hash(Buffer.from(passphrase))));
      const preimage = xdr.HashIdPreimage.envelopeTypeContractId(
        new xdr.HashIdPreimageContractId({
          networkId: hash(Buffer.from(passphrase)),
          contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(
            new xdr.ContractIdPreimageFromAddress({
              address: Address.fromString(deployer).toScAddress(),
              salt: Buffer.from(salt),
            }),
          ),
        }),
      );
      expect(contractIdFromDeployer(passphrase, deployer, salt)).toEqual(u8(hash(preimage.toXDR())));
    }
    expectCode(
      () => contractIdFromDeployer(NETWORK_PASSPHRASE.testnet, encodeAccountAddress(bytes(32)), salt),
      'invalid-address',
    );
    expectCode(
      () => contractIdFromDeployer(NETWORK_PASSPHRASE.testnet, deployer, bytes(31)),
      'invalid-length',
    );
  });
});

describe('user.id', () => {
  const contractId = bytes(32, 0x10);

  it('builds and parses', () => {
    const random = bytes(8, 0xf0);
    const id = buildUserId(contractId, random);
    expect(id).toHaveLength(41);
    expect(id[0]).toBe(1);
    expect(parseUserId(id)).toEqual({ version: 1, contractId, random });
  });

  it('uses fresh randomness by default', () => {
    const a = buildUserId(contractId);
    const b = buildUserId(contractId);
    expect(a.subarray(0, 33)).toEqual(b.subarray(0, 33));
    expect(a.subarray(33)).not.toEqual(b.subarray(33));
  });

  it('rejects wrong lengths and versions', () => {
    const id = buildUserId(contractId, bytes(8));
    expectCode(() => parseUserId(id.subarray(0, 40)), 'invalid-length');
    expectCode(() => parseUserId(new Uint8Array([...id, 0])), 'invalid-length');
    expectCode(() => parseUserId(new Uint8Array(0)), 'invalid-length');
    expectCode(() => parseUserId(new Uint8Array([2, ...id.subarray(1)])), 'unknown-version');
    expectCode(() => buildUserId(bytes(31)), 'invalid-length');
    expectCode(() => buildUserId(contractId, bytes(7)), 'invalid-length');
  });
});

describe('P-256 key_data', () => {
  const publicKey = p256.getPublicKey(bytes(32, 1), false);
  const key = (b: Uint8Array) => ({ algorithm: 'P-256' as const, bytes: b });
  const feePublicKey = bytes(32, 0xee);

  it('builds and parses for credential ids of 1 to 159 bytes', () => {
    for (const n of [1, 16, 64, 159]) {
      const credentialId = bytes(n, 0x30);
      const keyData = buildPasskeyKeyData({ publicKey: key(publicKey), feePublicKey, credentialId });
      expect(keyData).toHaveLength(97 + n);
      expect(keyData.subarray(0, 65)).toEqual(publicKey);
      expect(parsePasskeyKeyData(keyData)).toEqual({ algorithm: 'P-256', publicKey, feePublicKey, credentialId });
    }
  });

  it('rejects an oversized or empty credential id', () => {
    expectCode(
      () => buildPasskeyKeyData({ publicKey: key(publicKey), feePublicKey, credentialId: bytes(160) }),
      'invalid-length',
    );
    expectCode(
      () => buildPasskeyKeyData({ publicKey: key(publicKey), feePublicKey, credentialId: bytes(0) }),
      'invalid-length',
    );
    expectCode(
      () => parsePasskeyKeyData(new Uint8Array([...publicKey, ...feePublicKey, ...bytes(160)])),
      'invalid-length',
    );
    expectCode(() => parsePasskeyKeyData(new Uint8Array([...publicKey, ...feePublicKey])), 'invalid-length');
  });

  it('rejects bad public keys and fee keys', () => {
    const compressed = p256.getPublicKey(bytes(32, 1), true);
    expectCode(
      () => buildPasskeyKeyData({ publicKey: key(compressed), feePublicKey, credentialId: bytes(4) }),
      'invalid-length',
    );
    const prefixed = publicKey.slice();
    prefixed[0] = 0x02;
    expectCode(
      () => buildPasskeyKeyData({ publicKey: key(prefixed), feePublicKey, credentialId: bytes(4) }),
      'invalid-public-key',
    );
    const offCurve = publicKey.slice();
    offCurve[64]! ^= 1;
    expectCode(
      () => buildPasskeyKeyData({ publicKey: key(offCurve), feePublicKey, credentialId: bytes(4) }),
      'invalid-public-key',
    );
    expectCode(
      () => parsePasskeyKeyData(new Uint8Array([...offCurve, ...feePublicKey, 1])),
      'invalid-public-key',
    );
    expectCode(
      () => buildPasskeyKeyData({ publicKey: key(publicKey), feePublicKey: bytes(33), credentialId: bytes(4) }),
      'invalid-length',
    );
  });
});

describe('ML-DSA key_data', () => {
  const pk87 = mlDsaKeyPairFromSeed(bytes(32)).publicKey;
  const backup = bytes(32, 0xb0);
  const feeAccount = bytes(32, 0xf0);

  it('builds and parses a recovery key_data', () => {
    const keyData = buildMlDsaKeyData({
      role: 'recovery',
      publicKey: pk87,
      backupFeeSignerPublicKey: backup,
      feeAccountPublicKey: feeAccount,
    });
    expect(keyData).toHaveLength(99);
    expect([...keyData.subarray(32, 35)]).toEqual([0x01, 0x57, 0x01]);
    expect(parseMlDsaKeyData(keyData)).toEqual({
      role: 'recovery',
      version: 1,
      param: 'ML-DSA-87',
      publicKeyHash: keyData.subarray(0, 32),
      backupFeeSignerPublicKey: backup,
      feeAccountPublicKey: feeAccount,
    });
  });

  it('builds and parses a hardening key_data for each parameter set', () => {
    for (const [param, byte] of [
      ['ML-DSA-44', 0x2c],
      ['ML-DSA-65', 0x41],
      ['ML-DSA-87', 0x57],
    ] as const) {
      const publicKey = mlDsaKeyPairFromSeed(bytes(32), param).publicKey;
      const keyData = buildMlDsaKeyData({ role: 'hardening', publicKey });
      expect([...keyData.subarray(32)]).toEqual([0x01, byte, 0x02]);
      expect(parseMlDsaKeyData(keyData)).toEqual({
        role: 'hardening',
        version: 1,
        param,
        publicKeyHash: keyData.subarray(0, 32),
      });
    }
  });

  it('rejects bad fields and lengths', () => {
    const hardening = buildMlDsaKeyData({ role: 'hardening', publicKey: pk87 });
    const recovery = buildMlDsaKeyData({
      role: 'recovery',
      publicKey: pk87,
      backupFeeSignerPublicKey: backup,
      feeAccountPublicKey: feeAccount,
    });
    const at = (src: Uint8Array, i: number, v: number) => {
      const c = src.slice();
      c[i] = v;
      return c;
    };
    expectCode(() => parseMlDsaKeyData(at(hardening, 32, 2)), 'unknown-version');
    expectCode(() => parseMlDsaKeyData(at(hardening, 33, 0x58)), 'invalid-field');
    expectCode(() => parseMlDsaKeyData(at(hardening, 34, 0)), 'invalid-field');
    expectCode(() => parseMlDsaKeyData(at(hardening, 34, 1)), 'invalid-length');
    expectCode(() => parseMlDsaKeyData(new Uint8Array([...hardening, 0])), 'invalid-length');
    expectCode(() => parseMlDsaKeyData(recovery.subarray(0, 98)), 'invalid-length');
    expectCode(() => parseMlDsaKeyData(new Uint8Array([...recovery, 0])), 'invalid-length');
    expectCode(() => parseMlDsaKeyData(hardening.subarray(0, 34)), 'invalid-length');
    expectCode(() => buildMlDsaKeyData({ role: 'hardening', publicKey: bytes(100) }), 'invalid-length');
    expectCode(
      () =>
        buildMlDsaKeyData({
          role: 'recovery',
          publicKey: pk87,
          backupFeeSignerPublicKey: bytes(31),
          feeAccountPublicKey: feeAccount,
        }),
      'invalid-length',
    );
  });
});

describe('network constants', () => {
  it('are valid contract addresses', async () => {
    const { P256_VERIFIER } = await import('../src/index.ts');
    for (const a of Object.values(P256_VERIFIER)) expect(decodeContractAddress(a)).toHaveLength(32);
  });
});

describe('muxed addresses', () => {
  const key = bytes(32, 0x21);
  const g = encodeAccountAddress(key);
  const c = encodeContractAddress(key);

  it('mux and unmux G and C addresses', async () => {
    const { muxAddress, unmuxAddress, decodeMuxedAccountAddress, decodeMuxedContractAddress } =
      await import('../src/index.ts');
    for (const id of [0n, 1n, 258n, (1n << 64n) - 1n]) {
      const m = muxAddress(g, id);
      const w = muxAddress(c, id);
      expect(m[0]).toBe('M');
      expect(w[0]).toBe('W');
      expect(m).toHaveLength(69);
      expect(unmuxAddress(m)).toEqual({ address: g, id });
      expect(unmuxAddress(w)).toEqual({ address: c, id });
      expect(decodeMuxedAccountAddress(m)).toEqual({ publicKey: key, id });
      expect(decodeMuxedContractAddress(w)).toEqual({ contractId: key, id });
      expect(m).toBe(
        StrKey.encodeMed25519PublicKey(
          Buffer.concat([key, Buffer.from(id.toString(16).padStart(16, '0'), 'hex')]),
        ),
      );
    }
    expectCode(() => muxAddress(g, -1n), 'invalid-field');
    expectCode(() => muxAddress(g, 1n << 64n), 'invalid-field');
    expectCode(() => unmuxAddress(g), 'invalid-address');
  });

  it('classifies destinations', async () => {
    const { classifyDestination, muxAddress } = await import('../src/index.ts');
    const m = muxAddress(g, 7n);
    const w = muxAddress(c, 7n);
    expect(classifyDestination(g)).toEqual({ kind: 'G', address: g, publicKey: key });
    expect(classifyDestination(c)).toEqual({ kind: 'C', address: c, contractId: key });
    expect(classifyDestination(m)).toEqual({ kind: 'M', address: m, base: g, id: 7n, publicKey: key });
    expect(classifyDestination(w)).toEqual({ kind: 'W', address: w, base: c, id: 7n, contractId: key });
    const flipLast = (s: string) => s.slice(0, -1) + (s.endsWith('A') ? 'B' : 'A');
    for (const bad of [
      '',
      ' ' + g,
      g + ' ',
      g.toLowerCase(),
      flipLast(g), // checksum
      flipLast(w), // checksum or non-zero padding bit
      w.slice(0, -1) + 'Z', // the last character's spare bit set
      g.slice(0, 55),
      m.slice(0, 56),
      'S' + g.slice(1),
      StrKey.encodeEd25519SecretSeed(Buffer.from(key)),
      StrKey.encodeMed25519PublicKey(Buffer.alloc(40)).replace(/^M/, 'W'),
      'X'.repeat(56),
    ]) {
      expect(classifyDestination(bad), JSON.stringify(bad)).toEqual({ kind: 'invalid' });
    }
  });

  it('round-trips M and W through the SCAddress codec', async () => {
    const { scAddressFromStrKey, scAddressToStrKey, muxAddress } = await import('../src/index.ts');
    for (const a of [muxAddress(g, 99n), muxAddress(c, 99n)])
      expect(scAddressToStrKey(scAddressFromStrKey(a))).toBe(a);
    expect(scAddressFromStrKey(muxAddress(c, 5n))).toEqual({
      type: 'muxedContract',
      id: 5n,
      contractId: key,
    });
  });
});

describe('Stellar Asset Contract ids', () => {
  it('match @stellar/stellar-base for 4- and 12-character codes on every network', () => {
    const issuer = Keypair.random().publicKey();
    for (const passphrase of Object.values(NETWORK_PASSPHRASE)) {
      for (const code of ['X', 'USDC', 'yUSDC', 'ABCDEFGHIJKL']) {
        const asset = new Asset(code, issuer);
        expect(classicAssetXdr(code, issuer)).toEqual(u8(asset.toXDRObject().toXDR()));
        expect(encodeContractAddress(stellarAssetContractId(passphrase, code, issuer))).toBe(asset.contractId(passphrase));
      }
    }
  });

  it('gives the mainnet addresses of USDC and EURC', () => {
    const id = (code: string, issuer: string) => encodeContractAddress(stellarAssetContractId(NETWORK_PASSPHRASE.mainnet, code, issuer));
    expect(id('USDC', 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN')).toBe('CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75');
    expect(id('EURC', 'GDHU6WRG4IEQXM5NZ4BMPKOXHW76MZM4Y2IEMFDVXBSDP6SJY4ITNPP2')).toBe('CDTKPWPLOURQA2SGTKTUQOWRCBZEORB4BWBOMJ3D3ZTQQSGE5F6JBQLV');
  });

  it('refuses a code that is not 1 to 12 letters or digits, and an issuer that is not a G account', () => {
    const issuer = Keypair.random().publicKey();
    for (const code of ['', 'ABCDEFGHIJKLM', 'US-D', 'ÜSD']) expectCode(() => classicAssetXdr(code, issuer), 'invalid-field');
    expect(() => classicAssetXdr('USDC', encodeContractAddress(bytes(32)))).toThrow();
  });
});
