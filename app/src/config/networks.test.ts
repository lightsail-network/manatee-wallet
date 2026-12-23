import { describe, expect, it } from 'vitest';
import { DEPLOYMENTS, feeLimits as limitsOf, feeRules as rulesOf, MAINNET_ASSETS, MAINNET_AQUARIUS, stellarAssetContract, TESTNET_AQUARIUS } from '@manatee/chain';
import { xlm } from '../lib/amount';
import { chainConfigFor } from '../wallet/real/chainConfig';
import { localNetwork, MAINNET, networkConfig, selectedNetwork, TESTNET, onDevelopmentHost } from './networks';
import { parseLocalNetwork } from './localNetwork';

describe('network configuration', () => {
  it.each([MAINNET, TESTNET] as const)('$id: runs on the deployment of its own network', ({ id, networkPassphrase, rpcUrl, contracts }) => {
    const { nativeToken: _, ...deployed } = contracts;
    expect({ networkPassphrase, rpcUrl, contracts: deployed }).toEqual(DEPLOYMENTS[id as 'mainnet' | 'testnet']);
  });

  it('has swaps on mainnet and testnet, each through its own router, and none on a local network', () => {
    expect(chainConfigFor(MAINNET, MAINNET.rpcUrl)?.aquarius).toBe(MAINNET_AQUARIUS);
    expect(chainConfigFor(TESTNET, TESTNET.rpcUrl)?.aquarius).toBe(TESTNET_AQUARIUS);
    expect(MAINNET_AQUARIUS.router).not.toBe(TESTNET_AQUARIUS.router);
    expect(MAINNET.swapVenues.map((v) => v.venue)).toEqual(['aquarius']);
    expect(TESTNET.swapVenues.map((v) => v.venue)).toEqual(['aquarius']);
    expect(localNetwork(null).swapVenues).toEqual([]);
  });

  it('keeps mainnet’s money as it is, with testnet’s and a local network’s the same', () => {
    const mainnet = {
      amounts: {
        activationMinimum: 50_000_000n,
        feeAccountKeeps: 35_000_000n,
        feeRemindBelow: 10_000_000n,
        feeEmptyBelow: 100_000n,
      },
      feeLimits: { call: 10_000_000n, creation: 20_000_000n, inclusion: 1_000_000n },
      feeRules: {
        keepSpendable: 20_000_000n,
        moveThreshold: 1_000_000n,
        lowSpendable: 10_000_000n,
        topUpFee: 200_000n,
        activationMinimum: 50_000_000n,
        recoveryMinSpendable: 500_000n,
      },
    };
    for (const { amounts, feeLimits, feeRules } of [MAINNET, TESTNET, localNetwork(null)]) expect({ amounts, feeLimits, feeRules }).toEqual(mainnet);
    for (const network of [MAINNET, TESTNET]) {
      const cfg = chainConfigFor(network, network.rpcUrl)!;
      expect([limitsOf(cfg), rulesOf(cfg)]).toEqual([mainnet.feeLimits, mainnet.feeRules]);
    }
  });

  it.each([MAINNET, TESTNET, localNetwork(null)])('$id: the amounts fit each other', ({ amounts, feeLimits, feeRules }) => {
    const locked = amounts.feeAccountKeeps - feeRules.keepSpendable;
    expect(locked).toBe(xlm(1, 5_000_000));
    // Even a creation at its limit leaves the fee account above the reminder.
    expect(amounts.activationMinimum - locked - feeLimits.creation).toBeGreaterThanOrEqual(feeRules.lowSpendable);
    // What activates a wallet is more than its fee account keeps: something reaches the wallet.
    expect(amounts.activationMinimum).toBeGreaterThan(amounts.feeAccountKeeps);
    // Until the reminder shows, the fee account can pay for any call nobody has to confirm.
    expect(feeRules.lowSpendable).toBeGreaterThanOrEqual(feeLimits.call);
    expect(amounts.feeEmptyBelow).toBeLessThan(amounts.feeRemindBelow);
    expect(amounts.feeRemindBelow).toBeLessThan(feeRules.keepSpendable);
    expect(feeRules.moveThreshold).toBeLessThan(feeRules.keepSpendable);
    expect([amounts.activationMinimum, amounts.feeRemindBelow]).toEqual([feeRules.activationMinimum, feeRules.lowSpendable]);
  });

  it('uses mainnet unless the build says otherwise', () => {
    expect(selectedNetwork().id).toBe('mainnet');
    expect(networkConfig('testnet').networkPassphrase).toBe('Test SDF Network ; September 2015');
  });

  it('keeps a development testnet build on localhost under localhost, and nothing else', () => {
    // The test page is served from http://localhost.
    expect(location.hostname).toBe('localhost');
    const local = onDevelopmentHost(TESTNET, true);
    expect(local.rpId).toBe('localhost');
    expect(local.origin).toBe(location.origin);
    expect(local.contracts).toBe(TESTNET.contracts);
    // A production build keeps the wallet's own site, and so does mainnet in any build.
    expect(onDevelopmentHost(TESTNET, false)).toBe(TESTNET);
    expect(onDevelopmentHost(MAINNET, true)).toBe(MAINNET);
  });

  it('keeps a development build served over https under that host, never a production build or mainnet', () => {
    const tunnel = { hostname: 'air.folk-iwato.ts.net', protocol: 'https:', origin: 'https://air.folk-iwato.ts.net' };
    const local = localNetwork(null);
    for (const config of [TESTNET, local]) {
      expect(onDevelopmentHost(config, true, tunnel)).toMatchObject({ rpId: 'air.folk-iwato.ts.net', origin: 'https://air.folk-iwato.ts.net', contracts: config.contracts });
      expect(onDevelopmentHost(config, false, tunnel)).toBe(config);
      // Plain http from another host: not a secure context, left alone.
      expect(onDevelopmentHost(config, true, { hostname: '192.168.1.5', protocol: 'http:', origin: 'http://192.168.1.5:5173' })).toBe(config);
    }
    expect(onDevelopmentHost(MAINNET, true, tunnel)).toBe(MAINNET);
    expect(onDevelopmentHost(MAINNET, false, tunnel)).toBe(MAINNET);
  });

  it('carries the native token of each network', () => {
    expect(MAINNET.contracts.nativeToken).toBe('CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA');
    expect(TESTNET.contracts.nativeToken).toBe('CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC');
    expect(TESTNET.rpcUrl).toBe('https://soroban-testnet.stellar.org');
  });

  it('reads a local network file of the agreed shape, and refuses anything else', () => {
    const file = {
      rpcUrl: 'http://localhost:8121/rpc',
      networkPassphrase: 'Standalone Network ; February 2017',
      friendbotUrl: 'http://localhost:8121/friendbot',
      nativeToken: 'C0',
      contracts: { deployer: 'C1', recoveryIndex: 'C2', mlDsaVerifier: 'C3', p256Verifier: 'C4', accountWasmHash: 'ab' },
      fixtures: { thresholdPolicy: 'C5' },
    };
    const parsed = parseLocalNetwork(file);
    expect(parsed).toEqual({ ...file, assets: [] });
    const local = localNetwork(parsed);
    expect(local.contracts.deployer).toBe('C1');
    expect(local.contracts.nativeToken).toBe('C0');
    expect(local.contracts.knownAccountWasmHashes).toEqual(['ab']);
    expect(local.rpcUrl).toBe('http://localhost:8121/rpc');
    expect(local.friendbotUrl).toBe('http://localhost:8121/friendbot');
    expect(local.fixtures.thresholdPolicy).toBe('C5');
    expect(local.rpId).toBe('localhost');
    expect(local.origin).toBe(location.hostname === 'localhost' ? location.origin : 'http://localhost:5173');
    const { friendbotUrl: _f, nativeToken: _n, fixtures: _x, ...older } = file;
    expect(parseLocalNetwork(older)).toEqual({ ...older, friendbotUrl: null, nativeToken: null, assets: [], fixtures: { thresholdPolicy: null } });
    expect(parseLocalNetwork({ ...file, nativeToken: 7 })).toBeNull();
    expect(parseLocalNetwork({ ...file, contracts: { ...file.contracts, deployer: 5 } })).toBeNull();
    expect(parseLocalNetwork(null)).toBeNull();
    expect(localNetwork(null).contracts.deployer).toBeNull();
  });
});

describe('the listed assets', () => {
  it('are the reviewed list on mainnet and Circle\'s USDC and EURC on testnet', () => {
    expect(MAINNET.assets).toBe(MAINNET_ASSETS);
    expect(MAINNET.assets.map((a) => a.code)).toEqual(['USDC', 'EURC', 'PYUSD', 'AQUA', 'yXLM', 'yUSDC', 'BTC', 'ETH', 'XRP', 'BLND', 'XRF', 'USDGLO', 'USDY', 'CETES', 'USTRY', 'ARST', 'AUDD', 'NGNC']);
    expect(MAINNET.assets.map((a) => a.order)).toEqual(MAINNET.assets.map((_, i) => i + 1));
    expect(TESTNET.assets.map((a) => a.order)).toEqual([1, 2]);
    expect(TESTNET.assets.map((a) => [a.code, a.contract])).toEqual([
      ['USDC', 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA'],
      ['EURC', 'CCUUDM434BMZMYWYDITHFXHDMIVTGGD6T2I5UKNX5BSLXLW7HVR4MCGZ'],
    ]);
    for (const network of [MAINNET, TESTNET]) {
      for (const a of network.assets) expect(a.contract, a.code).toBe(stellarAssetContract(a, network.networkPassphrase));
    }
  });

  it('have their icons bundled in public/coins, every one of them', () => {
    const coins = new Set(Object.keys(import.meta.glob('../../public/coins/*')).map((path) => path.split('/').pop()));
    expect(coins.has('XLM.png')).toBe(true);
    for (const a of [...MAINNET.assets, ...TESTNET.assets]) if (a.icon !== null) expect(coins.has(a.icon), a.code).toBe(true);
    expect(MAINNET.assets.filter((a) => a.icon === null).map((a) => a.code)).toEqual([]);
  });

  it('come from the local network file, each checked', () => {
    const passphrase = 'Standalone Network ; February 2017';
    const issuer = 'GB2WOLZT6UAUNAHJVFWLIW57YLCXM7OQ3Y3NX34UNOUH45CGQIHJF3T7';
    const contract = stellarAssetContract({ code: 'TEST', issuer }, passphrase);
    const file = {
      rpcUrl: 'http://localhost:8121/rpc',
      networkPassphrase: passphrase,
      contracts: { deployer: 'C1', recoveryIndex: 'C2', mlDsaVerifier: 'C3', p256Verifier: 'C4', accountWasmHash: 'ab' },
      assets: [{ code: 'TEST', issuer, domain: 'localhost', order: 1, contract, icon: null }],
    };
    expect(localNetwork(parseLocalNetwork(file)).assets).toEqual(file.assets);
    expect(parseLocalNetwork({ ...file, assets: [{ ...file.assets[0], contract: 'CNOPE' }] })).toBeNull();
    expect(localNetwork(null).assets).toEqual([]);
  });
});

describe('passkey algorithms at creation', () => {
  it('asks for ES256 only, also where the network has the ML-DSA passkey contracts', async () => {
    const { newPasskeys } = await import('../wallet/createReal');
    const file = { rpcUrl: 'http://localhost:8121/rpc', networkPassphrase: 'Standalone Network ; February 2017', contracts: { deployer: 'D', recoveryIndex: 'R', mlDsaVerifier: 'M', p256Verifier: 'P', accountWasmHash: 'abcd', mlDsaPasskeyVerifier: 'V', keyRegistry: 'K' } };
    for (const network of [MAINNET, TESTNET, localNetwork(parseLocalNetwork(file))]) {
      const offered: number[][] = [];
      const credentials = {
        create: (options?: CredentialCreationOptions) => {
          offered.push((options?.publicKey?.pubKeyCredParams ?? []).map((p) => p.alg));
          return Promise.reject(Object.assign(new Error('cancelled'), { name: 'NotAllowedError' }));
        },
        get: () => Promise.reject(new Error('not used')),
      };
      await newPasskeys(network, credentials).create({ userId: new Uint8Array(32), userName: 'x', challenge: new Uint8Array(32) });
      expect(offered).toEqual([[-7]]);
    }
    expect(parseLocalNetwork({ ...file, contracts: { ...file.contracts, keyRegistry: 7 } })).toBeNull();
  });
});
