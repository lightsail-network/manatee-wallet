import { describe, expect, it } from 'vitest';
import { checkRecoveryCode, normaliseRecoveryCode, generateRecoveryCode, P256_VERIFIER } from '@manatee/core';
import { defaultLang, formatAmount, nextPasskeyName, parseAmount, sameWords, shorten, wordsProblem } from '../src/logic.ts';
import { DEFAULT_RPC_URL, KNOWN_NETWORKS, isAllowedRpcUrl, knownSettings, missingContracts, settingsFromNetworkFile, toChainConfig } from '../src/networks.ts';
import { TEXT, fill } from '../src/i18n.ts';

describe('amounts', () => {
  it('parses and formats decimal amounts', () => {
    expect(parseAmount('1', 7)).toBe(10_000_000n);
    expect(parseAmount(' 1,000.5 ', 7)).toBe(10_005_000_000n);
    expect(parseAmount('0.0000001', 7)).toBe(1n);
    expect(parseAmount('0.00000001', 7)).toBeNull();
    expect(parseAmount('0', 7)).toBeNull();
    expect(parseAmount('-1', 7)).toBeNull();
    expect(parseAmount('1e3', 7)).toBeNull();
    expect(parseAmount('.5', 7)).toBeNull();
    expect(parseAmount('3', 0)).toBe(3n);
    expect(parseAmount('1,234,567.25', 7)).toBe(12_345_672_500_000n);
    // Nothing past what an i128 holds, and no endless text.
    expect(parseAmount('170141183460469231731687303715884105727', 0)).toBe(2n ** 127n - 1n);
    expect(parseAmount('170141183460469231731687303715884105728', 0)).toBeNull();
    expect(parseAmount('1'.repeat(100_000), 7)).toBeNull();
    expect(formatAmount(10_005_000_000n, 7)).toBe('1,000.5');
    expect(formatAmount(1n, 7)).toBe('0.0000001');
    expect(formatAmount(0n, 7)).toBe('0');
    expect(formatAmount(-25n, 1)).toBe('-2.5');
  });
});

describe('amounts with commas', () => {
  it('reads a comma only as a thousands separator in its right place', () => {
    // A decimal comma (1,5 meant as 1.5) must not become 15.
    for (const bad of ['1,5', '1,25', '12,34', '1,2345', '1,000,00', ',100', '100,', '1,,000', '1000,000', '1,000.5,0', '0,5', '1.000,5']) {
      expect(parseAmount(bad, 7), bad).toBeNull();
    }
    expect(parseAmount('1,000', 7)).toBe(10_000_000_000n);
    expect(parseAmount('12,345', 7)).toBe(123_450_000_000n);
  });

  it('refuses a number of decimals no token has', () => {
    expect(parseAmount('1', 39)).toBeNull();
  });
});

describe('words', () => {
  it('reports the first problem', () => {
    expect(wordsProblem(checkRecoveryCode('abandon abandon'))).toEqual({ kind: 'count', count: 2 });
    expect(wordsProblem(checkRecoveryCode('abandon foo'))).toEqual({ kind: 'unknown', positions: [2] });
    expect(wordsProblem(checkRecoveryCode('abandon '.repeat(24)))).toEqual({ kind: 'checksum' });
    expect(wordsProblem(checkRecoveryCode(generateRecoveryCode()))).toBeNull();
  });

  it('compares the typed-back words after normalisation', () => {
    const w = generateRecoveryCode();
    expect(sameWords(w, ` ${w.toUpperCase()} `, normaliseRecoveryCode)).toBe(true);
    expect(sameWords(w, w.split(' ').slice(0, 23).join(' '), normaliseRecoveryCode)).toBe(false);
  });
});

describe('small helpers', () => {
  it('names passkeys, shortens addresses, picks the language', () => {
    expect(nextPasskeyName(['manatee#01', 'phone', 'manatee#03'])).toBe('manatee#04');
    expect(nextPasskeyName([])).toBe('manatee#01');
    expect(shorten('GABCDEFGHIJKLMNOPQRSTUVWXYZ')).toBe('GABCDE…UVWXYZ');
    expect(defaultLang(['zh-CN', 'en'])).toBe('zh');
    expect(defaultLang(['zh-TW'])).toBe('zh');
    expect(defaultLang(['en-US', 'zh-CN'])).toBe('en');
    expect(defaultLang([])).toBe('en');
    expect(fill(TEXT.en.wordsCount, { count: 3 })).toBe('Enter all 24 words (3 so far).');
  });

  it('has the same keys in both languages', () => {
    expect(Object.keys(TEXT.zh).sort()).toEqual(Object.keys(TEXT.en).sort());
    expect(Object.keys(TEXT.zh.steps).sort()).toEqual(Object.keys(TEXT.en.steps).sort());
    for (const v of Object.values(TEXT.zh)) if (typeof v === 'string') expect(v).not.toContain('助记词');
  });
});

describe('networks', () => {
  it('knows testnet and mainnet', () => {
    expect(missingContracts(knownSettings('mainnet', 'https://rpc.example'))).toEqual([]);
    expect(missingContracts(knownSettings('testnet', 'https://rpc.example'))).toEqual([]);
    expect(KNOWN_NETWORKS.testnet.p256Verifier).toBe(P256_VERIFIER.testnet);
    expect(KNOWN_NETWORKS.testnet.p256Verifier).toBe('CCEZKI36QYEIMICPD25KOMEEUSSBAKKGOWBMIFPJR5T7N2SEMKJWVSP6');
    expect(KNOWN_NETWORKS.testnet.recoveryIndex).toBe('CDCA74NISUZGOOJVJFCCPZKHYIJIBLEPCPR47L65TCVY7FP3IWPSPHTV');
    expect(KNOWN_NETWORKS.testnet.mlDsaVerifier).toBe('CANJ3PIMAOBUEIJRQN7FZ2MHUISKQH7PDXHU4L5HLRMK6HSUSFTB6J43');
    expect(KNOWN_NETWORKS.testnet.mlDsaPasskeyVerifier).toBe('CAP46I65PW7MTSFCKQ2XEJ6OICNLNENVUT4MVYBK7PXAW3S7FYHVIKL5');
    expect(KNOWN_NETWORKS.testnet.keyRegistry).toBe('CC4FRXNJVANG545E5PH7SACIT6R2EPLGH645GBBDC6X72YVEBLZ3UPIZ');
    expect(KNOWN_NETWORKS.testnet.accountWasmHashes).toEqual(['6281ecdb2805f07891e261190609dc3768660a9eda4c6d7cf5518d4545ef7646']);
    // contracts/deployments/mainnet.json, generation 1.
    expect(KNOWN_NETWORKS.mainnet).toMatchObject({
      p256Verifier: P256_VERIFIER.mainnet,
      recoveryIndex: 'CCX4GI3XCJK6MR75N7HD457WFAOYGQMCJRMB7UAAJAB4J43GEQ7DUMXV',
      mlDsaVerifier: 'CA53SESKTNBJ67RVSGGSJNMOBY6NEC76UNGY24QTVDNTBBFCEN6ANNGW',
      mlDsaPasskeyVerifier: 'CCO6JMCVONWS75KUR7YMPXR6E2FTJ6U3K6ZPYHSFTKO3YXWLNQTCEAHO',
      keyRegistry: 'CAHBONSOCIRHQQIUNXOSBUEKDSF555ZJKYUHBVDA65XOBSJHXXSYACH7',
      accountWasmHashes: ['6281ecdb2805f07891e261190609dc3768660a9eda4c6d7cf5518d4545ef7646'],
    });
  });

  it('starts each known network with an allowed default RPC, the same ones the wallet uses', () => {
    expect(DEFAULT_RPC_URL).toEqual({ mainnet: 'https://rpc.lightsail.network', testnet: 'https://soroban-testnet.stellar.org' });
    for (const url of Object.values(DEFAULT_RPC_URL)) expect(isAllowedRpcUrl(url)).toBe(true);
  });

  it('allows https anywhere and http to this machine only', () => {
    expect(isAllowedRpcUrl('https://rpc.example/x')).toBe(true);
    expect(isAllowedRpcUrl('http://localhost:8000/rpc')).toBe(true);
    expect(isAllowedRpcUrl('http://127.0.0.1/rpc')).toBe(true);
    expect(isAllowedRpcUrl('http://rpc.example')).toBe(false);
    expect(isAllowedRpcUrl('https://user:pw@rpc.example')).toBe(false);
    expect(isAllowedRpcUrl('ftp://x')).toBe(false);
    expect(isAllowedRpcUrl('not a url')).toBe(false);
  });

  it('reads a network file', () => {
    const s = settingsFromNetworkFile(
      JSON.stringify({
        rpcUrl: 'http://localhost:8121/rpc',
        networkPassphrase: 'Standalone Network ; February 2017',
        contracts: {
          recoveryIndex: 'CBLTBDC5U5L4ZP3YHCAY53OUPBQRMQSH5QYSYVQRCVYYTIHSB3JVCH6K',
          mlDsaVerifier: 'CDT27NYM2UX3ZFBWFR6VUM4FCUNL2LLPAZVT6MEFU45KBGO2TS3Z3S5Z',
          p256Verifier: 'CA2QYNK5CMAR2J5KUMXQH5UX7YBP46U4E7ULGTM4LIUSFXFFD3XVC6AL',
          mlDsaPasskeyVerifier: 'CABZVEMLKWEUOLGAKBNMF2MDMBJFJUDFNP4QMMDDQNUEUNCUHAUGXXNM',
          keyRegistry: 'CDAXXS3TCMRX3KXS3LUR3UR2OEE6AOVNNJOUPNMRKKL757Y55MJZJFVO',
          accountWasmHash: '6281ecdb2805f07891e261190609dc3768660a9eda4c6d7cf5518d4545ef7646',
        },
      }),
    );
    expect(missingContracts(s)).toEqual([]);
    expect(s.rpId).toBeNull();
    expect(s.mlDsaPasskeyVerifier).toBe('CABZVEMLKWEUOLGAKBNMF2MDMBJFJUDFNP4QMMDDQNUEUNCUHAUGXXNM');
    expect(s.keyRegistry).toBe('CDAXXS3TCMRX3KXS3LUR3UR2OEE6AOVNNJOUPNMRKKL757Y55MJZJFVO');
    const cfg = toChainConfig(s);
    expect(cfg.nativeToken).toBe('CDMLFMKMMD7MWZP3FKUBZPVHTUEDLSX4BYGYKH4GCESXYHS3IHQ4EIG4');
    expect(cfg.knownAccountWasmHashes).toHaveLength(1);
    expect(cfg.contracts.mlDsaPasskeyVerifier).toBe('CABZVEMLKWEUOLGAKBNMF2MDMBJFJUDFNP4QMMDDQNUEUNCUHAUGXXNM');
    expect(cfg.contracts.keyRegistry).toBe('CDAXXS3TCMRX3KXS3LUR3UR2OEE6AOVNNJOUPNMRKKL757Y55MJZJFVO');
    expect(toChainConfig(knownSettings('mainnet', 'https://rpc.example')).contracts.keyRegistry).toBe('CAHBONSOCIRHQQIUNXOSBUEKDSF555ZJKYUHBVDA65XOBSJHXXSYACH7');
    expect(() => settingsFromNetworkFile('{}')).toThrow();
    expect(() => settingsFromNetworkFile('nope')).toThrow();
  });
});
