// The networks the wallet can run on. This module is the only place network
// values live: passphrases, RPC endpoints, contract addresses and hashes,
// the passkey RP ID and origin, and the wallet's money rules. Which network
// a build uses is chosen at build time with VITE_NETWORK (see selected()).

import {
  type AquariusConfig,
  DEFAULT_FEE_LIMITS,
  DEFAULT_FEE_RULES,
  type FeeAccountRules,
  type FeeLimits,
  type ListedAsset,
  MAINNET_AQUARIUS,
  MAINNET_ASSETS,
  TESTNET_AQUARIUS,
  TESTNET_ASSETS,
  TESTNET_FEE_LIMITS,
  TESTNET_FEE_RULES,
} from '@manatee/chain';
import { xlm, type Stroops } from '../lib/amount';
import { parseLocalNetwork, type LocalNetworkFile } from './localNetwork';
// app/local-network.json where it may be used (development, tests); null in other builds, so it never ships.
import localNetworkFile from 'virtual:manatee-local-network';

export type NetworkId = 'mainnet' | 'testnet' | 'local';

export interface NetworkContracts {
  /** The native XLM token contract (SAC). Null: the real service derives it from the passphrase. */
  nativeToken: string | null;
  /** Creates accounts. */
  deployer: string | null;
  /** Finds an account from its recovery code. */
  recoveryIndex: string | null;
  /** Verifies bare ML-DSA signatures (recovery code, hardening). */
  mlDsaVerifier: string | null;
  /** OpenZeppelin's P-256 (WebAuthn) verifier. */
  p256Verifier: string | null;
  /** Verifies a passkey's own ML-DSA signature (RFC 9964 passkeys). Null where it is not deployed yet. */
  mlDsaPasskeyVerifier: string | null;
  /** Registers an ML-DSA passkey's public key, which is too large to keep in a rule. Null where it is not deployed yet. */
  keyRegistry: string | null;
  /** The account code new wallets are created with, hex. */
  accountWasmHash: string | null;
  /** Account code the wallet recognises; anything else gets a warning. */
  knownAccountWasmHashes: string[];
}

/** A venue a network has, with what it needs there. */
export type SwapVenueConfig = { venue: 'aquarius'; config: AquariusConfig };

export interface NetworkConfig {
  id: NetworkId;
  /** Shown only where the network must be named: testnet and local builds. */
  name: string;
  networkPassphrase: string;
  rpcUrl: string;
  contracts: NetworkContracts;
  /** WebAuthn relying party ID and the origin passkeys are made on. */
  rpId: string;
  origin: string;
  /** Funds test accounts; local network only. */
  friendbotUrl: string | null;
  /** Contracts deployed only for tests; local network only. */
  fixtures: { thresholdPolicy: string | null };
  /** The assets the wallet lists besides XLM, with their token contracts and bundled icons (public/coins). */
  assets: readonly ListedAsset[];
  /** Where assets can be swapped. None: the wallet shows no swaps on this network. */
  swapVenues: readonly SwapVenueConfig[];
  /** The most a transaction may cost, by kind. */
  feeLimits: FeeLimits;
  /** What the fee account keeps, moves and is topped up with. */
  feeRules: FeeAccountRules;
  amounts: {
    /** XLM needed at the fee account to activate a wallet. */
    activationMinimum: Stroops;
    /** What the fee account keeps; the rest moves into the wallet. */
    feeAccountKeeps: Stroops;
    /** Remind the person to top up below this spendable fee balance. */
    feeRemindBelow: Stroops;
    /** Below this spendable balance the fee account cannot pay for a transaction. */
    feeEmptyBelow: Stroops;
    /** What the review shows as a send's network fee: more than a transfer costs on most days. */
    sendFeeEstimate: Stroops;
    /** What a top-up brings above what a pending transaction needs, so the next ones are covered too. */
    topUpMargin: Stroops;
  };
}

/** Locked by every network in a new wallet's fee account: 1 XLM for the account, 0.5 for its backup signer. */
const LOCKED = xlm(1, 5_000_000);

/** A network's money: chain's rules and limits, and the amounts here. What they must hold between them is in networks.test.ts. */
function money(feeRules: FeeAccountRules, feeLimits: FeeLimits, small: Pick<NetworkConfig['amounts'], 'feeEmptyBelow' | 'sendFeeEstimate' | 'topUpMargin'>) {
  const { activationMinimum, keepSpendable, lowSpendable } = feeRules;
  return { feeRules, feeLimits, amounts: { activationMinimum, feeAccountKeeps: keepSpendable + LOCKED, feeRemindBelow: lowSpendable, ...small } };
}

/** Mainnet's, and a local network's. */
const MONEY = money(DEFAULT_FEE_RULES, DEFAULT_FEE_LIMITS, { feeEmptyBelow: xlm(0, 100_000), sendFeeEstimate: xlm(0, 100_000), topUpMargin: xlm(0, 1_000_000) });
/** Testnet's, wide: its XLM is free, and its rent can rise many times over. */
const TESTNET_MONEY = money(TESTNET_FEE_RULES, TESTNET_FEE_LIMITS, { feeEmptyBelow: xlm(0, 1_000_000), sendFeeEstimate: xlm(0, 100_000), topUpMargin: xlm(10) });

/** spec/formats.md section 12. */
export const MAINNET: NetworkConfig = {
  id: 'mainnet',
  name: 'Mainnet',
  networkPassphrase: 'Public Global Stellar Network ; September 2015',
  rpcUrl: 'https://rpc.lightsail.network',
  // contracts/deployments/mainnet.json: generation 1, at fixed addresses (spec/formats.md section 12).
  // The P-256 passkey verifier is OpenZeppelin's instance.
  contracts: {
    nativeToken: 'CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA',
    deployer: 'CDRZZ3Y5QBMIQ73FBYW6KDWDNDR2LHBGFHTGSEVH5LT4GG4EG4GFMRHS',
    recoveryIndex: 'CCX4GI3XCJK6MR75N7HD457WFAOYGQMCJRMB7UAAJAB4J43GEQ7DUMXV',
    mlDsaVerifier: 'CA53SESKTNBJ67RVSGGSJNMOBY6NEC76UNGY24QTVDNTBBFCEN6ANNGW',
    p256Verifier: 'CB7HENHJ7NF34I5FFXQK7D5I3WWQRGB5O5XO77D3NXMT7LM7LOKRQ5YR',
    mlDsaPasskeyVerifier: 'CCO6JMCVONWS75KUR7YMPXR6E2FTJ6U3K6ZPYHSFTKO3YXWLNQTCEAHO',
    keyRegistry: 'CAHBONSOCIRHQQIUNXOSBUEKDSF555ZJKYUHBVDA65XOBSJHXXSYACH7',
    accountWasmHash: '6281ecdb2805f07891e261190609dc3768660a9eda4c6d7cf5518d4545ef7646',
    knownAccountWasmHashes: ['6281ecdb2805f07891e261190609dc3768660a9eda4c6d7cf5518d4545ef7646'],
  },
  rpId: 'app.manateewallet.com',
  origin: 'https://app.manateewallet.com',
  friendbotUrl: null,
  fixtures: { thresholdPolicy: null },
  assets: MAINNET_ASSETS,
  swapVenues: [{ venue: 'aquarius', config: MAINNET_AQUARIUS }],
  ...MONEY,
};

export const TESTNET: NetworkConfig = {
  id: 'testnet',
  name: 'Testnet',
  networkPassphrase: 'Test SDF Network ; September 2015',
  rpcUrl: 'https://soroban-testnet.stellar.org',
  // contracts/deployments/testnet.json: generation 1 of 2026-12-07, at fixed addresses (spec/formats.md section 12).
  // The P-256 passkey verifier here is our own copy of OpenZeppelin's code.
  contracts: {
    nativeToken: 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC',
    deployer: 'CBHLYH5P7KHG5JON6ZH7GBYKAZADYYNXMRJTO4REZG52B2KQVFWQVH7F',
    recoveryIndex: 'CDCA74NISUZGOOJVJFCCPZKHYIJIBLEPCPR47L65TCVY7FP3IWPSPHTV',
    mlDsaVerifier: 'CANJ3PIMAOBUEIJRQN7FZ2MHUISKQH7PDXHU4L5HLRMK6HSUSFTB6J43',
    p256Verifier: 'CCEZKI36QYEIMICPD25KOMEEUSSBAKKGOWBMIFPJR5T7N2SEMKJWVSP6',
    mlDsaPasskeyVerifier: 'CAP46I65PW7MTSFCKQ2XEJ6OICNLNENVUT4MVYBK7PXAW3S7FYHVIKL5',
    keyRegistry: 'CC4FRXNJVANG545E5PH7SACIT6R2EPLGH645GBBDC6X72YVEBLZ3UPIZ',
    accountWasmHash: '6281ecdb2805f07891e261190609dc3768660a9eda4c6d7cf5518d4545ef7646',
    knownAccountWasmHashes: ['6281ecdb2805f07891e261190609dc3768660a9eda4c6d7cf5518d4545ef7646'],
  },
  rpId: 'testnet.manateewallet.com',
  origin: 'https://testnet.manateewallet.com',
  friendbotUrl: 'https://friendbot.stellar.org',
  fixtures: { thresholdPolicy: null },
  assets: TESTNET_ASSETS,
  swapVenues: [{ venue: 'aquarius', config: TESTNET_AQUARIUS }],
  ...TESTNET_MONEY,
};

/**
 * A local network, from app/local-network.json (written by a script, not in
 * git). Everything comes from the file; without it, only the defaults the
 * script uses, and no contracts.
 */
export function localNetwork(file: LocalNetworkFile | null): NetworkConfig {
  return {
    id: 'local',
    name: 'Local',
    networkPassphrase: file?.networkPassphrase ?? 'Standalone Network ; February 2017',
    rpcUrl: file?.rpcUrl ?? 'http://localhost:8121/rpc',
    friendbotUrl: file?.friendbotUrl ?? null,
    fixtures: { thresholdPolicy: file?.fixtures.thresholdPolicy ?? null },
    assets: file?.assets ?? [],
    swapVenues: [],
    contracts: {
      nativeToken: file?.nativeToken ?? null,
      deployer: file?.contracts.deployer ?? null,
      recoveryIndex: file?.contracts.recoveryIndex ?? null,
      mlDsaVerifier: file?.contracts.mlDsaVerifier ?? null,
      p256Verifier: file?.contracts.p256Verifier ?? null,
      mlDsaPasskeyVerifier: file?.contracts.mlDsaPasskeyVerifier ?? null,
      keyRegistry: file?.contracts.keyRegistry ?? null,
      accountWasmHash: file?.contracts.accountWasmHash ?? null,
      knownAccountWasmHashes: file?.contracts.accountWasmHash ? [file.contracts.accountWasmHash] : [],
    },
    rpId: 'localhost',
    origin: localOrigin(),
    ...MONEY,
  };
}

/** The page's own origin when it is served from localhost on any port; else Vite's default. */
function localOrigin(): string {
  const here = typeof location === 'undefined' ? null : location;
  return here !== null && here.hostname === 'localhost' && here.protocol === 'http:' ? here.origin : 'http://localhost:5173';
}


export function networkConfig(id: NetworkId): NetworkConfig {
  switch (id) {
    case 'mainnet':
      return MAINNET;
    case 'testnet':
      return TESTNET;
    case 'local':
      return localNetwork(parseLocalNetwork(localNetworkFile));
  }
}

function isNetworkId(value: unknown): value is NetworkId {
  return value === 'mainnet' || value === 'testnet' || value === 'local';
}

/** The network this build runs on: VITE_NETWORK, mainnet when unset. */
export function selectedNetwork(): NetworkConfig {
  const id: unknown = import.meta.env.VITE_NETWORK;
  return onDevelopmentHost(networkConfig(isNetworkId(id) ? id : 'mainnet'), import.meta.env.DEV);
}

/**
 * A passkey belongs to one site, so a development server cannot use the
 * testnet wallet's passkeys. A development build of the testnet or local
 * network therefore keeps its passkeys under the host it is served from:
 * `localhost` over http, or any host over https (a phone reaching the dev
 * server through a private tunnel). Wallets made there open only there.
 * Never in a production build, and never for mainnet.
 */
export function onDevelopmentHost(
  config: NetworkConfig,
  development: boolean,
  here: Pick<Location, 'hostname' | 'protocol' | 'origin'> | null = typeof location === 'undefined' ? null : location,
): NetworkConfig {
  if (!development || (config.id !== 'testnet' && config.id !== 'local') || here === null) return config;
  const served = here.protocol === 'https:' || (here.protocol === 'http:' && here.hostname === 'localhost');
  if (!served) return config;
  return { ...config, rpId: here.hostname, origin: here.origin };
}
