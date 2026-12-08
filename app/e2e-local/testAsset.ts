// The local network's test asset (TEST): its issuer, whose key the local
// network script writes into app/local-network.json for tests, pays any
// address (a transfer from the issuer mints).

import { configFromNetworkFile, prepareContractCall, softwareFeePayer, submitRecord, transferCall, type NetworkFile } from '@manatee/chain';
import { ed25519KeyPairFromSeed, encodeAccountAddress } from '@manatee/core';

export interface TestAssetFile {
  assets?: { code: string; issuer: string; domain: string; contract: string }[];
  fixtures?: { testAssetIssuerSecret?: string };
}

/** The 32-byte seed of an `S…` secret key (base32: a version byte, the seed, a checksum). */
export function secretSeed(text: string): Uint8Array {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const bytes: number[] = [];
  let bits = 0;
  let value = 0;
  for (const c of text) {
    value = ((value << 5) | alphabet.indexOf(c)) & 0xffff;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((value >>> bits) & 0xff);
    }
  }
  return Uint8Array.from(bytes.slice(1, 33));
}

export function testAssetOf(file: TestAssetFile): { code: string; issuer: string; domain: string; contract: string; issuerSeed: Uint8Array } {
  const asset = file.assets?.[0];
  const secret = file.fixtures?.testAssetIssuerSecret;
  if (!asset || !secret) throw new Error('app/local-network.json has no test asset: run contracts/scripts/local-network.sh deploy');
  const issuerSeed = secretSeed(secret);
  if (encodeAccountAddress(ed25519KeyPairFromSeed(issuerSeed).publicKey) !== asset.issuer) throw new Error('the issuer key is not the test asset issuer');
  return { ...asset, issuerSeed };
}

/** Pays `amount` of TEST to `to`. */
export async function mintTestAsset(file: TestAssetFile & NetworkFile, to: string, amount: bigint): Promise<void> {
  const asset = testAssetOf(file);
  const cfg = configFromNetworkFile(file, { timeoutMs: 30_000 });
  const payer = softwareFeePayer(asset.issuer, asset.issuerSeed);
  const prepared = await prepareContractCall(cfg, { feePayer: payer, call: transferCall(asset.contract, asset.issuer, to, amount), label: 'mint' });
  const { outcome } = await submitRecord(cfg, prepared.record, { feePayer: payer });
  if (outcome.status !== 'confirmed') throw new Error(`mint: ${outcome.status}`);
}
