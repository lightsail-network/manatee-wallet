/** The table the app and the recovery tool read is what is deployed, as contracts/scripts/deploy.sh recorded it. */
import { decodeContractAddress } from '@manatee/core';
import { describe, expect, it } from 'vitest';
import mainnet from '../../../../contracts/deployments/mainnet.json';
import testnet from '../../../../contracts/deployments/testnet.json';
import { DEPLOYMENTS } from '../../src/index.ts';

describe('DEPLOYMENTS', () => {
  it.each([mainnet, testnet])('$network is the deployment in contracts/deployments', (deployed) => {
    const { networkPassphrase, contracts } = DEPLOYMENTS[deployed.network as 'mainnet' | 'testnet'];
    const { accountWasmHash, knownAccountWasmHashes, ...addresses } = contracts;
    expect(networkPassphrase).toBe(deployed.networkPassphrase);
    expect(addresses).toEqual(Object.fromEntries(Object.entries(deployed.contracts).map(([name, { address }]) => [name, address])));
    for (const address of Object.values(addresses)) expect(decodeContractAddress(address)).toHaveLength(32);
    // The account code deployed now is the only one there has been.
    expect(accountWasmHash).toBe(deployed.accountWasmHash);
    expect(knownAccountWasmHashes).toEqual([deployed.accountWasmHash]);
  });
});
