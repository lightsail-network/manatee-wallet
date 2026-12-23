/**
 * The wallet's contracts on mainnet and testnet, and the RPC used there by
 * default: one table for the app and the recovery tool, so that both always
 * point at the same deployment. `test/unit/networks.test.ts` compares it with
 * `contracts/deployments/`.
 */
import { NETWORK_PASSPHRASE, P256_VERIFIER } from '@manatee/core';

export interface Deployment {
  readonly networkPassphrase: string;
  readonly rpcUrl: string;
  readonly contracts: {
    readonly deployer: string;
    readonly recoveryIndex: string;
    readonly mlDsaVerifier: string;
    readonly p256Verifier: string;
    readonly mlDsaPasskeyVerifier: string;
    readonly keyRegistry: string;
    /** The account code new wallets are created with, hex. */
    readonly accountWasmHash: string;
    /** Account code the wallet and the recovery tool recognise, the one above included. */
    readonly knownAccountWasmHashes: readonly string[];
  };
}

/** spec/formats.md section 12. */
export const DEPLOYMENTS: Readonly<Record<'mainnet' | 'testnet', Deployment>> = {
  // Generation 1, at fixed addresses. The P-256 passkey verifier is OpenZeppelin's instance.
  mainnet: {
    networkPassphrase: NETWORK_PASSPHRASE.mainnet,
    rpcUrl: 'https://rpc.lightsail.network',
    contracts: {
      deployer: 'CDRZZ3Y5QBMIQ73FBYW6KDWDNDR2LHBGFHTGSEVH5LT4GG4EG4GFMRHS',
      recoveryIndex: 'CCX4GI3XCJK6MR75N7HD457WFAOYGQMCJRMB7UAAJAB4J43GEQ7DUMXV',
      mlDsaVerifier: 'CA53SESKTNBJ67RVSGGSJNMOBY6NEC76UNGY24QTVDNTBBFCEN6ANNGW',
      p256Verifier: P256_VERIFIER.mainnet,
      mlDsaPasskeyVerifier: 'CCO6JMCVONWS75KUR7YMPXR6E2FTJ6U3K6ZPYHSFTKO3YXWLNQTCEAHO',
      keyRegistry: 'CAHBONSOCIRHQQIUNXOSBUEKDSF555ZJKYUHBVDA65XOBSJHXXSYACH7',
      accountWasmHash: '6281ecdb2805f07891e261190609dc3768660a9eda4c6d7cf5518d4545ef7646',
      knownAccountWasmHashes: ['6281ecdb2805f07891e261190609dc3768660a9eda4c6d7cf5518d4545ef7646'],
    },
  },
  // Generation 1 of 2026-12-07, at fixed addresses. The P-256 passkey verifier is our own copy of OpenZeppelin's code.
  testnet: {
    networkPassphrase: NETWORK_PASSPHRASE.testnet,
    rpcUrl: 'https://soroban-testnet.stellar.org',
    contracts: {
      deployer: 'CBHLYH5P7KHG5JON6ZH7GBYKAZADYYNXMRJTO4REZG52B2KQVFWQVH7F',
      recoveryIndex: 'CDCA74NISUZGOOJVJFCCPZKHYIJIBLEPCPR47L65TCVY7FP3IWPSPHTV',
      mlDsaVerifier: 'CANJ3PIMAOBUEIJRQN7FZ2MHUISKQH7PDXHU4L5HLRMK6HSUSFTB6J43',
      p256Verifier: P256_VERIFIER.testnet,
      mlDsaPasskeyVerifier: 'CAP46I65PW7MTSFCKQ2XEJ6OICNLNENVUT4MVYBK7PXAW3S7FYHVIKL5',
      keyRegistry: 'CC4FRXNJVANG545E5PH7SACIT6R2EPLGH645GBBDC6X72YVEBLZ3UPIZ',
      accountWasmHash: '6281ecdb2805f07891e261190609dc3768660a9eda4c6d7cf5518d4545ef7646',
      knownAccountWasmHashes: ['6281ecdb2805f07891e261190609dc3768660a9eda4c6d7cf5518d4545ef7646'],
    },
  },
};
