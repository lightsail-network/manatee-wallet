/**
 * Refreshes the mainnet asset list for a person to review: each issuer's own
 * stellar.toml for its home domain and icon. The list keeps our own order
 * (MAINNET_ASSETS, by importance); this script never changes it. Next to each
 * asset it prints StellarExpert's current rating rank, as information only.
 * It changes nothing in the repository; compare its output with
 * MAINNET_ASSETS in src/assets.ts and copy across what you agree with (icons,
 * once checked and resized to 96 px, go to app/public/coins). Run by hand
 * only, with plain Node 22.18+:
 *
 *   node scripts/refresh-assets.ts [--top 200] [--out list.json] [--icons dir]
 *
 * --top    how far down StellarExpert's rating to look for the ranks shown (default 200)
 * --out    write the JSON there instead of to standard output
 * --icons  download each listed asset's icon into this directory, for review
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { NETWORK_PASSPHRASE } from '@manatee/core';
import { MAINNET_ASSETS, byOrder, stellarAssetContract } from '../src/assets.ts';

const { values } = parseArgs({ options: { top: { type: 'string', default: '200' }, out: { type: 'string' }, icons: { type: 'string' } } });
const TOP = Number(values.top);
if (!Number.isInteger(TOP) || TOP < 1) throw new Error('--top takes a whole number');

const RATING = 'https://api.stellar.expert/explorer/public/asset/?sort=rating&order=desc';
const HEADERS = { 'user-agent': 'asset-list-refresh' };

interface Ranked {
  readonly code: string;
  readonly issuer: string | null;
  readonly domain: string | null;
  readonly rank: number;
}

/** StellarExpert's rating, best first: rank 1 is XLM. Information only. */
async function rating(top: number): Promise<Ranked[]> {
  const out: Ranked[] = [];
  let url: string | null = `${RATING}&limit=${Math.min(top, 200)}`;
  while (url !== null && out.length < top) {
    const r = await fetch(url, { headers: HEADERS });
    if (!r.ok) throw new Error(`StellarExpert: HTTP ${r.status}`);
    const page = (await r.json()) as { _embedded: { records: { asset: string; domain?: string }[] }; _links?: { next?: { href: string } } };
    const records = page._embedded.records;
    if (records.length === 0) break;
    for (const rec of records) {
      const [code = '', issuer = null] = rec.asset.split('-');
      out.push({ code, issuer, domain: rec.domain ?? null, rank: out.length + 1 });
    }
    const next = page._links?.next?.href;
    url = next ? new URL(next, RATING).href : null;
  }
  return out.slice(0, top);
}

/** The `[[CURRENCIES]]` tables of a stellar.toml: string values only, which is all this needs. */
function currencies(toml: string): Record<string, string>[] {
  const tables: Record<string, string>[] = [];
  let current: Record<string, string> | null = null;
  for (const raw of toml.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('[')) {
      current = line === '[[CURRENCIES]]' ? {} : null;
      if (current) tables.push(current);
      continue;
    }
    const m = /^([A-Za-z_]+)\s*=\s*"((?:[^"\\]|\\.)*)"/.exec(line);
    if (current && m) current[m[1] as string] = (m[2] as string).replace(/\\"/g, '"');
  }
  return tables;
}

/** The icon the issuer's stellar.toml gives for this asset, or why there is none. */
async function tomlImage(domain: string, code: string, issuer: string): Promise<{ image: string | null; note?: string }> {
  try {
    const r = await fetch(`https://${domain}/.well-known/stellar.toml`, { headers: HEADERS, signal: AbortSignal.timeout(15_000) });
    if (!r.ok) return { image: null, note: `stellar.toml: HTTP ${r.status}` };
    const entry = currencies(await r.text()).find((c) => c['code'] === code && c['issuer'] === issuer);
    if (!entry) return { image: null, note: 'not in its stellar.toml' };
    return entry['image'] ? { image: entry['image'] } : { image: null, note: 'no image in its stellar.toml' };
  } catch (e) {
    return { image: null, note: `stellar.toml: ${String(e)}` };
  }
}

const ranked = await rating(TOP);
const rankOf = (code: string, issuer: string) => ranked.find((r) => r.code === code && r.issuer === issuer);

// Our order, as it is: only domains and icons are refreshed.
const assets = [];
for (const a of byOrder(MAINNET_ASSETS)) {
  const r = rankOf(a.code, a.issuer);
  // The issuer's home domain (where its stellar.toml is) may be a subdomain of the one the wallet shows.
  const homeDomain = r?.domain ?? a.domain;
  const icon = await tomlImage(homeDomain, a.code, a.issuer);
  assets.push({
    order: a.order,
    code: a.code,
    issuer: a.issuer,
    domain: a.domain,
    homeDomain,
    contract: stellarAssetContract(a, NETWORK_PASSPHRASE.mainnet),
    image: icon.image,
    ...(icon.note ? { note: icon.note } : {}),
    // Information only: it does not decide the order.
    stellarExpertRank: r?.rank ?? null,
  });
}

const result = {
  network: 'public',
  order: 'our own, by importance (MAINNET_ASSETS); XLM first, outside the list',
  rankSource: `${RATING} (position in that list, XLM = 1), taken ${new Date().toISOString().slice(0, 10)}; information only`,
  assets,
};
const json = `${JSON.stringify(result, null, 2)}\n`;
if (values.out) writeFileSync(values.out, json);
else process.stdout.write(json);

if (values.icons) {
  mkdirSync(values.icons, { recursive: true });
  for (const a of assets) {
    if (!a.image) continue;
    try {
      const r = await fetch(a.image, { headers: HEADERS, signal: AbortSignal.timeout(20_000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const type = r.headers.get('content-type') ?? '';
      const ext = type.includes('svg') ? 'svg' : type.includes('png') ? 'png' : type.includes('jpeg') ? 'jpg' : type.includes('webp') ? 'webp' : 'bin';
      writeFileSync(join(values.icons, `${a.code}.${ext}`), new Uint8Array(await r.arrayBuffer()));
    } catch (e) {
      console.error(`${a.code}: icon not downloaded (${String(e)})`);
    }
  }
}
