import { describe, expect, it } from 'vitest';
import { Keypair } from '@stellar/stellar-sdk/base';
import { bytesToHex } from '@manatee/core';
import {
  NetworkError,
  RpcClient,
  lookupRecoveryIndex,
  readClassicAccount,
  readContract,
  readTokenBalance,
  readWalletAccount,
} from '../../src/index.ts';
import { cfg, friendbot, network } from './env.ts';

describe('reading the local network', () => {
  it('reads contracts and their code', async () => {
    const deployer = await readContract(cfg, network.contracts.deployer);
    expect(deployer.state).toBe('live');
    const token = await readContract(cfg, network.nativeToken);
    expect(token.state === 'live' && token.value.wasmHash).toBeNull();
    const missing = await readContract(cfg, 'CAAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQC526');
    expect(missing.state).toBe('missing');
    expect((await readWalletAccount(cfg, 'CAAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQC526')).state).toBe('missing');
  });

  it('reads a classic account and its XLM balance', async () => {
    const kp = Keypair.random();
    expect((await readClassicAccount(cfg, kp.publicKey())).state).toBe('missing');
    await friendbot(kp.publicKey());
    const a = await readClassicAccount(cfg, kp.publicKey());
    if (a.state !== 'live') throw new Error('expected live');
    expect(a.value.balance).toBe(10_000n * 10_000_000n);
    expect(a.value.masterWeight).toBe(1);
    expect(a.value.signers).toEqual([]);
    expect(a.value.locked).toBe(10_000_000n);
    expect(a.value.spendable).toBe(a.value.balance - 10_000_000n);
    expect(await readTokenBalance(cfg, network.nativeToken, kp.publicKey())).toBe(a.value.balance);
  });

  it('reads the recovery index', async () => {
    expect(await lookupRecoveryIndex(cfg, new Uint8Array(32).fill(9))).toBeNull();
  });

  it('tells an unreachable network from an error answer', async () => {
    const dead = new RpcClient({ url: 'http://127.0.0.1:9/rpc', timeoutMs: 2000 });
    await expect(dead.getLatestLedger()).rejects.toBeInstanceOf(NetworkError);
    const slow = new RpcClient({ url: network.rpcUrl, timeoutMs: 1, fetch: (u, i) => new Promise((res) => setTimeout(() => res(fetch(u, i)), 50)) });
    await expect(slow.getLatestLedger()).rejects.toBeInstanceOf(NetworkError);
    void bytesToHex;
  });
});
