import {
  BASE_RESERVE, ContractCallError, FEE_RULES, FeeTooHighError, changeTrustOp, feeAccountStatus, prepareClassic, prepareContractCall, prepareMoveExcess,
  feeRules, keepOp, keptSpendable, readBalances, readClassicAccount, recordFee, transferCall,
  type BalanceRead, type ChainConfig, type FeePayer, type ListedAsset, type Outcome, type TxRecord,
} from '@manatee/chain';
import type { RelayAssetProgress, RelayAssetResult } from '../types';

export interface RelayAccount {
  cfg: ChainConfig;
  feePayer: FeePayer;
  wallet: string;
  submit(record: TxRecord): Promise<Outcome>;
}

function readRelay({ cfg, wallet, feePayer }: RelayAccount, assets: readonly ListedAsset[]) {
  return readBalances(cfg, { holder: wallet, tokens: [], account: feePayer.address, accountAssets: assets });
}

/** The issuer's AUTH_REQUIRED flag would leave a new line unable to take payments. */
export async function canAddAsset(cfg: ChainConfig, asset: ListedAsset) {
  const issuer = await readClassicAccount(cfg, asset.issuer);
  return issuer.state === 'live' && !issuer.value.authRequired;
}

function moveAsset({ cfg, feePayer, wallet }: RelayAccount, asset: ListedAsset, amount: bigint) {
  return prepareContractCall(cfg, {
    feePayer, call: transferCall(asset.contract, feePayer.address, wallet, amount), label: 'move-relay-asset',
  });
}

/** Called inside the service's transaction queue. Retries start from the ledger. */
export async function addAsset(relay: RelayAccount, asset: ListedAsset): Promise<'stopped' | 'low' | bigint> {
  const { cfg, feePayer } = relay;
  const read = await readRelay(relay, [asset]);
  const line = read.lines.get(asset.contract);
  if (line) return line.authorized ? 0n : 'stopped';
  if (read.account?.state !== 'live' || !(await canAddAsset(cfg, asset))) return 'stopped';
  const record = await prepareClassic(cfg, { feePayer, operations: [changeTrustOp(asset)], label: 'add-relay-asset' });
  if (read.account.value.spendable < BASE_RESERVE + recordFee(record)) return 'low';
  const outcome = await relay.submit(record);
  if (outcome.status !== 'confirmed') return 'stopped';
  return (await readRelay(relay, [asset])).lines.get(asset.contract)?.authorized ? outcome.feeCharged : 'stopped';
}

export async function removeAsset(relay: RelayAccount, asset: ListedAsset, progress?: RelayAssetProgress): Promise<RelayAssetResult> {
  const { cfg, feePayer } = relay;
  const line = (await readRelay(relay, [asset])).lines.get(asset.contract);
  if (!line) return 'done';
  if (line.balance > 0n) {
    progress?.('move', line.balance);
    const transfer = await moveAsset(relay, asset, line.balance);
    const moved = await relay.submit(transfer.record);
    if (moved.status !== 'confirmed') return 'stopped';
    const after = (await readRelay(relay, [asset])).lines.get(asset.contract);
    if (!after) return 'done';
    if (after.balance !== 0n) return 'stopped';
  }
  progress?.('remove', line.balance);
  // The network also rejects a zero limit if another deposit races this read.
  const record = await prepareClassic(cfg, { feePayer, operations: [changeTrustOp(asset, 0n)], label: 'remove-relay-asset' });
  const outcome = await relay.submit(record);
  return outcome.status === 'confirmed' ? 'done' : 'stopped';
}

/**
 * What the Relay account keeps spendable, in a data entry of its own, which
 * locks 0.5 XLM. The network's own amount needs none. Retries start from the ledger.
 */
export async function changeKeep({ cfg, feePayer, submit }: RelayAccount, amount: bigint): Promise<RelayAssetResult> {
  const account = await readClassicAccount(cfg, feePayer.address);
  if (account.state !== 'live') return 'stopped';
  const rules = feeRules(cfg);
  if (keptSpendable(rules, account.value) === amount) return 'done';
  const back = amount === rules.keepSpendable;
  const record = await prepareClassic(cfg, { feePayer, operations: [keepOp(back ? null : amount)], label: 'change-keep' });
  const locks = back || account.value.keepSpendable !== undefined ? 0n : BASE_RESERVE;
  if (account.value.spendable < locks + recordFee(record)) return 'low';
  return (await submit(record)).status === 'confirmed' ? 'done' : 'stopped';
}

/** Issued payments can change only the line, without touching the G account entry. */
export function relayIdle(read: BalanceRead, ownLedger?: number): boolean {
  const cutoff = read.latestLedger - FEE_RULES.relayWait;
  if (read.accountModified === undefined || (read.accountModified > cutoff && read.accountModified !== ownLedger)) return false;
  for (const line of read.lines.values()) {
    if (line.balance > 0n && !(line.lastModified <= cutoff)) return false;
  }
  return true;
}

/**
 * One pass over an idle account. Check freshness again after each simulation.
 * Only changes made by this pass may skip the wait. Any other spend consumes
 * the sequence number and stops the pass, including one by another device.
 */
export async function moveReceipts(relay: RelayAccount, assets: readonly ListedAsset[], initial: BalanceRead) {
  const { cfg, feePayer, wallet } = relay;
  let snapshot = initial;
  let ownLedger: number | undefined;
  const issued = assets.filter((a) => (initial.lines.get(a.contract)?.balance ?? 0n) > 0n);
  // Pay for issued transfers before sizing the amount of XLM to keep.
  for (const asset of [...issued, null]) {
    if (snapshot.account?.state !== 'live' || !relayIdle(snapshot, ownLedger)) return;
    const source = snapshot.account.value;
    const line = asset && snapshot.lines.get(asset.contract);
    if (asset && (!line?.authorized || line.balance <= 0n)) continue;
    if (!asset && !feeAccountStatus(cfg, source).shouldMoveExcess) return;
    let transfer;
    try {
      transfer = asset && line
        ? await moveAsset(relay, asset, line.balance)
        : await prepareMoveExcess(cfg, { feePayer, wallet });
    } catch (error) {
      // A token that cannot move must not block the other balances. No
      // transaction has been submitted yet, so the sequence is still usable.
      if (asset && (error instanceof ContractCallError || error instanceof FeeTooHighError)) continue;
      throw error;
    }
    if (!transfer) continue;
    const current = await readRelay(relay, assets);
    if (current.account?.state !== 'live' || !relayIdle(current, ownLedger) ||
        current.account.value.sequence !== source.sequence || BigInt(transfer.record.sequence) !== source.sequence + 1n) return;
    const outcome = await relay.submit(transfer.record);
    if (outcome.status !== 'confirmed' || !asset) return;
    ownLedger = outcome.ledger;
    snapshot = await readRelay(relay, assets);
    if (snapshot.account?.state !== 'live' || snapshot.account.value.sequence !== source.sequence + 1n) return;
  }
}
