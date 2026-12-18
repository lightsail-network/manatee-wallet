/**
 * The page's building blocks, as the wallet draws them: the shore, the sea
 * and the seagrass bed, the manatee, addresses in groups of four, QR codes,
 * coins. Everything that carries data is built with DOM calls (text is
 * never parsed as markup); only the fixed drawings below are parsed.
 */
import qrcode from 'qrcode-generator';
import { COIN_ICONS } from './coins.ts';
import { T } from './text.ts';

export type Child = Node | string | null | undefined | false;
export type Props = Record<string, string | number | boolean | ((e: Event) => void) | undefined>;

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === false) continue;
    if (typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = String(v);
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, String(v));
  }
  append(el, children);
  return el;
}

export function append(el: Element, children: readonly Child[]): void {
  for (const c of children) if (c !== null && c !== undefined && c !== false) el.append(c);
}

/** A fixed drawing (never data) as nodes. */
function drawing(markup: string): Element {
  const t = document.createElement('template');
  t.innerHTML = markup;
  return t.content.firstElementChild as Element;
}

// ------------------------------------------------------------------ drawings

const CHEVRON_DOWN = '<svg viewBox="0 0 12 8" aria-hidden="true"><path d="M1.5 1.5 6 6l4.5-4.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const RIGHT = '<svg viewBox="0 0 9 16" aria-hidden="true"><path d="M1.5 1.5 7.5 8l-6 6.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const LEFT = '<svg viewBox="0 0 9 16" aria-hidden="true"><path d="M7.5 1.5 1.5 8l6 6.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const TICK = '<svg viewBox="0 0 32 32"><path d="M7 16.5 13.5 23 25 9.5" fill="none" stroke="currentColor" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const DEVICE = '<svg viewBox="0 0 20 20" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="2.5" width="10" height="15" rx="2.5"/><path d="M8.5 14.5h3"/></g></svg>';
const DOWNLOAD = '<svg viewBox="0 0 20 20" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M10 3v9.5M6 8.8l4 4 4-4M4 16.5h12"/></g></svg>';
const PAGE = '<svg viewBox="0 0 20 20" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 2.5h5.5L15 6v9.5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-11a2 2 0 0 1 2-2z"/><path d="M7.5 9.5h4.5M7.5 13h4.5"/></g></svg>';
const SURF = '<svg class="waterline" viewBox="0 0 430 24" preserveAspectRatio="none" aria-hidden="true"><path fill="#c9eee7" d="M0 24V12c36-10 72-10 108 0s72 10 108 0 72-10 108 0 72 10 106 0v12z"/><path fill="none" stroke="#fff" stroke-width="2.5" stroke-opacity=".75" vector-effect="non-scaling-stroke" d="M0 12c36-10 72-10 108 0s72 10 108 0 72-10 108 0 72 10 106 0"/></svg>';
const GRASS = '<svg class="grass" viewBox="0 0 430 64" preserveAspectRatio="xMidYMax slice" aria-hidden="true"><g fill="none" stroke="#4a9474" stroke-width="9" stroke-linecap="round"><path d="M20 70Q24 40 14 12"/><path d="M64 70Q60 44 70 20"/><path d="M110 70Q114 38 104 8"/><path d="M156 70Q152 46 162 24"/><path d="M202 70Q206 40 196 14"/><path d="M248 70Q244 44 254 18"/><path d="M294 70Q298 38 288 10"/><path d="M340 70Q336 46 346 22"/><path d="M386 70Q390 40 380 12"/><path d="M424 70Q420 46 428 26"/></g><g fill="none" stroke="#225e47" stroke-width="11" stroke-linecap="round"><path d="M6 70Q4 52 12 38"/><path d="M40 70Q44 48 36 28"/><path d="M86 70Q84 54 92 40"/><path d="M132 70Q136 50 128 32"/><path d="M178 70Q176 54 184 42"/><path d="M224 70Q228 48 220 30"/><path d="M270 70Q268 54 276 38"/><path d="M316 70Q320 50 312 34"/><path d="M362 70Q360 54 368 40"/><path d="M406 70Q410 50 402 30"/></g></svg>';
const BODY = 'M36 82C34 60 52 51 78 38c32-16 98-20 136 6 16 10 26 20 36 24 8-16 46-20 50 8 4 28-32 36-48 16-12 8-26 16-44 20-38 14-96 14-128 2-22-4-42-12-44-32z';

export const chevronDown = () => drawing(CHEVRON_DOWN);
export const right = () => drawing(RIGHT);
export const tick = () => drawing(TICK);
export const deviceMark = () => drawing(DEVICE);
export const downloadMark = () => drawing(DOWNLOAD);
export const pageMark = () => drawing(PAGE);
const surf = () => drawing(SURF);
const grass = () => drawing(GRASS);

let clips = 0;
/** The wallet's manatee. */
export function manatee(cls = ''): Element {
  const id = `mc${(clips += 1)}`;
  return drawing(`<svg class="manatee${cls ? ' ' + cls : ''}" viewBox="0 0 312 150" aria-hidden="true"><defs><clipPath id="${id}"><path d="${BODY}"/></clipPath></defs><circle cx="22" cy="52" r="5" fill="none" stroke="#fff" stroke-width="2" opacity=".85"/><circle cx="11" cy="34" r="3" fill="none" stroke="#fff" stroke-width="2" opacity=".7"/><g class="body"><path fill="#8b97a1" d="${BODY}"/><g clip-path="url(#${id})"><ellipse cx="56" cy="95" rx="24" ry="18" fill="#a9b3bb"/><path fill="#a6b0b9" opacity=".8" d="M84 45c32-18 90-20 124 3-36-10-88-10-124-3z"/><ellipse cx="75" cy="81" rx="8" ry="4.5" fill="#f2a3b3" opacity=".65"/></g><path fill="#7b8791" d="M104 104c-6 16-12 30-4 38 10 8 28-4 34-32z"/><circle cx="78" cy="66" r="3.8" fill="#0f4c5c"/><circle cx="79.3" cy="64.6" r="1.3" fill="#fff"/><path d="M44 99q9 7 20 1" fill="none" stroke="#0f4c5c" stroke-width="2" stroke-linecap="round" opacity=".55"/></g></svg>`);
}

export const bubbles = () => h('span', { class: 'bubbles', 'aria-hidden': 'true' }, h('i'), h('i'), h('i'));

// ------------------------------------------------------------------ parts

/** The wallet's Address: the full address for copying and reading aloud, shown in groups of four with the ends bold. */
export function address(value: string): HTMLElement {
  const groups = value.match(/.{1,4}/g) ?? [];
  const last = groups.length - 1;
  const tail = (groups[last]?.length ?? 4) < 4 ? last - 1 : last;
  const cells = h('span', { class: 'cells', 'aria-hidden': 'true' });
  groups.forEach((g, i) => cells.append(h('span', { class: i === 0 || i >= tail ? 'group end' : 'group' }, ...[...g].map((c) => h('span', {}, c)))));
  const code = h('code', {}, h('span', { class: 'vh addr-text' }, value), cells);
  // Copying a selection takes the address without the breaks the layout adds.
  code.addEventListener('copy', (e) => {
    const text = document.getSelection()?.toString().replace(/\s+/g, '') ?? '';
    if (text === '') return;
    e.preventDefault();
    e.clipboardData?.setData('text/plain', text);
  });
  return h('p', { class: 'addr' }, code);
}

/** A real QR code, drawn as the wallet draws one: one SVG path. */
export function qr(value: string): HTMLElement {
  const q = qrcode(0, 'M');
  q.addData(value, 'Byte');
  q.make();
  const n = q.getModuleCount();
  let d = '';
  for (let y = 0; y < n; y += 1) for (let x = 0; x < n; x += 1) if (q.isDark(y, x)) d += `M${x} ${y}h1v1h-1z`;
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', `0 0 ${n} ${n}`);
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', T.qrLabel);
  svg.setAttribute('shape-rendering', 'crispEdges');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('fill', '#0f4c5c');
  path.setAttribute('d', d);
  svg.append(path);
  return h('div', { class: 'qr' }, svg);
}

/** The letter fallback's colour, from the code, as the wallet derives it. */
function fallbackColour(code: string): string {
  let n = 0;
  for (const c of code) n = (Math.imul(n, 31) + (c.codePointAt(0) ?? 0)) >>> 0;
  return `hsl(${n % 360} 45% 34%)`;
}

/** An asset's mark: its icon from inside this file, or the code's first letter in a circle. */
export function coin(asset: { readonly code: string; readonly icon: string | null }): HTMLElement {
  const src = asset.icon === null ? undefined : COIN_ICONS[asset.icon];
  if (src !== undefined) return h('span', { class: 'coin', 'aria-hidden': 'true' }, h('img', { src, alt: '' }));
  const el = h('span', { class: 'coin', 'aria-hidden': 'true' }, ([...asset.code][0] ?? '').toUpperCase());
  el.style.setProperty('--c', fallbackColour(asset.code));
  return el;
}

/** A token the wallet does not list, as the wallet's authorisation page shows one: unverified first, the name it gives itself after, softer. */
export function unverified(name: string): Node[] {
  return [h('span', { class: 'coin blank', 'aria-hidden': 'true' }, '?'), h('span', { class: 'asset-name' }, h('span', { class: 'tag warn' }, T.unverified), h('b', { class: 'soft' }, name))];
}

export function assetName(code: string, domain: string): HTMLElement {
  return h('span', { class: 'asset-name' }, h('b', {}, code), domain ? h('span', {}, domain) : null);
}

export function waiting(text: string): HTMLElement {
  return h('div', { class: 'waiting', role: 'status' }, bubbles(), h('b', {}, text));
}

export const title = (text: string) => h('h1', { class: 'title' }, text);
export const lead = (text: string) => h('p', { class: 'lead' }, text);
export const btn = (text: string, onclick: () => void, cls = 'btn') => h('button', { class: cls, type: 'button', onclick }, text);
export const errorLine = (text = '') => h('p', { class: 'error', role: 'alert' }, text);
export const stack = (...children: Child[]) => h('div', { class: 'stack' }, ...children);

export function kv(rows: readonly (readonly [string, Node | string])[], cls = 'kv'): HTMLElement {
  return h('dl', { class: cls }, ...rows.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]));
}

/** A copy button: says Copied only when the clipboard took the text. */
export function copyButton(text: string, label: string, cls = 'link'): HTMLButtonElement {
  const b = btn(label, () => {
    void navigator.clipboard.writeText(text).then(
      () => {
        b.textContent = T.copied;
        setTimeout(() => (b.textContent = label), 2000);
      },
      () => undefined,
    );
  }, cls);
  return b;
}

// ------------------------------------------------------------------ frames

/** The page's name after the brand, or at the end of a page further in: the network too, when it is not Mainnet. */
export function toolName(network: string | null): HTMLElement {
  return h('span', { class: 'network-name' }, network === null ? T.tool : `${T.tool} · ${network}`);
}

export function backLink(label: string, go: () => void): HTMLElement {
  const a = h('a', { class: 'back', href: '#' }, drawing(LEFT), label);
  a.addEventListener('click', (e) => {
    e.preventDefault();
    go();
  });
  return a;
}

/** The header with the brand: the first page, the wallet, and what runs. */
export function shoreBrand(network: string | null, end?: Node): HTMLElement {
  return h('header', { class: 'shore' }, h('span', { class: 'brand-line' }, h('span', { class: 'brand' }, T.brand), toolName(network)), end ? h('span', { class: 'head-end' }, end) : null);
}

/** The header of a page further in: the way back, and the tool's name at the end. */
export function shoreBack(network: string | null, label: string, go: () => void): HTMLElement {
  return h('header', { class: 'shore' }, backLink(label, go), h('span', { class: 'head-end' }, toolName(network)));
}

/** The strip of water above a page on the bed. */
export function diveBack(network: string | null, label: string, go: () => void): HTMLElement {
  return h('header', { class: 'dive with-network' }, backLink(label, go), h('span', { class: 'head-end' }, toolName(network)));
}

export type Group = 'ui-wallet' | 'ui-settings' | 'ui-onboarding';

export interface Screen {
  readonly group: Group;
  readonly root: HTMLElement;
}

/** A page in the water. */
export function water(head: HTMLElement, body: readonly Child[], options: { wide?: boolean; cls?: string; group?: Group } = {}): Screen {
  const sea = h('main', { class: 'sea' }, surf());
  append(sea, body);
  return { group: options.group ?? 'ui-wallet', root: h('div', { class: ['app', options.wide ? 'wide' : '', options.cls ?? ''].filter(Boolean).join(' ') }, head, sea) };
}

/** A page on the seagrass bed. */
export function bed(head: HTMLElement, body: readonly Child[], options: { wide?: boolean } = {}): Screen {
  const floor = h('main', { class: 'bed' }, grass());
  append(floor, body);
  return { group: 'ui-settings', root: h('div', { class: options.wide ? 'app wide' : 'app' }, head, floor) };
}

/** The wallet's home: water over the bed. */
export function home(head: HTMLElement, sea: readonly Child[], floor: readonly Child[]): Screen {
  const water = h('main', { class: 'sea to-bed' }, surf());
  append(water, sea);
  const bedPart = h('section', { class: 'bed' }, grass());
  append(bedPart, floor);
  return { group: 'ui-wallet', root: h('div', { class: 'app wide home' }, head, water, bedPart) };
}

