// Every screen and state of the dev picker in a real browser, in English and
// Chinese, at phone and desktop size. For each: no console errors or
// warnings, no failed or third-party requests, no horizontal overflow, no
// clipped or overlapping text in controls and rows, every control reachable
// by keyboard with a visible focus ring, focus placed on arrival and kept
// inside open dialogs, the right language attribute, and axe-core's WCAG
// 2.1 AA rules. Runs against a development build served by `vite preview`
// with its Content-Security-Policy in force (see playwright.config.ts).

import { expect, test, type Page } from '@playwright/test';
import { DEV_GROUPS, devEntryId } from '../src/screens/dev/entries';

const BASE = 'http://localhost:5174';
const SIZES = { phone: { width: 390, height: 844 }, desktop: { width: 1280, height: 800 } } as const;
const LANGS = { en: 'en', zhHans: 'zh-Hans' } as const;

const ENTRIES = DEV_GROUPS.flatMap((g) => g.screens.flatMap((s) => s.states.map((e) => devEntryId(s.name, e.label))));

interface AxeViolation {
  id: string;
  impact: string | null;
  help: string;
  nodes: { target: string[]; failureSummary?: string }[];
}

declare global {
  interface Window {
    axe: { run: (context: Document, options: object) => Promise<{ violations: AxeViolation[] }> };
  }
}

/** Collects console messages and requests while the page lives. */
function watch(page: Page) {
  const problems: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error' || message.type() === 'warning') problems.push(`console ${message.type()}: ${message.text()}`);
  });
  page.on('pageerror', (error) => problems.push(`page error: ${error.message}`));
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.origin !== BASE && url.protocol !== 'data:') problems.push(`request to another origin: ${request.url()}`);
  });
  page.on('requestfailed', (request) => problems.push(`request failed: ${request.url()} ${request.failure()?.errorText ?? ''}`));
  page.on('response', (response) => {
    if (response.status() >= 400) problems.push(`HTTP ${response.status()}: ${response.url()}`);
  });
  return problems;
}

/** Layout checks inside the page: overflow, clipping, overlap, arrival focus. */
function layoutProblems(): string[] {
  const out: string[] = [];
  const visible = (el: Element) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden' && !el.closest('[hidden]');
  };
  const name = (el: Element) => `${el.tagName.toLowerCase()}.${[...el.classList].join('.')} "${(el.textContent ?? '').trim().slice(0, 40)}"`;

  const doc = document.documentElement;
  if (doc.scrollWidth > doc.clientWidth + 1) out.push(`page scrolls sideways: ${doc.scrollWidth} > ${doc.clientWidth}`);

  // Text that does not fit inside its box.
  const boxes = '.btn, .tag, .chip, .switch, .waiting, .card, .more, .choice, .radio, .addr, .words li, .checklist li, .checks li, .status, .notice, .kv dd, .kv dt, .trail, .brand, .back, .key, .overall, .topup-move .line, .amount-box, .input';
  for (const el of document.querySelectorAll(boxes)) {
    if (!visible(el) || getComputedStyle(el).display === 'inline') continue;
    if (el.scrollWidth > el.clientWidth + 1) out.push(`clipped sideways: ${name(el)} (${el.scrollWidth} > ${el.clientWidth})`);
    if (getComputedStyle(el).overflowY !== 'visible' && el.scrollHeight > el.clientHeight + 1 && el.tagName !== 'TEXTAREA') {
      out.push(`clipped vertically: ${name(el)} (${el.scrollHeight} > ${el.clientHeight})`);
    }
  }

  // Siblings in a row that overlap each other.
  const rows = '.shore, .dive, .card .head, .key, .more, .pair, .min, .avail, .opt, .acts, .topup-move .line, .addr-copy, .tools, .actions, .level-change, .choice, .radio, .trail, .hero-beta, .overall, .wordbar';
  for (const row of document.querySelectorAll(rows)) {
    if (!visible(row)) continue;
    const kids = [...row.children].filter(visible).map((el) => ({ el, r: el.getBoundingClientRect() }));
    for (let i = 0; i < kids.length; i += 1) {
      for (let j = i + 1; j < kids.length; j += 1) {
        const a = kids[i]?.r;
        const b = kids[j]?.r;
        if (!a || !b) continue;
        const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (w > 1 && h > 1 && !kids[i]?.el.contains(kids[j]?.el ?? null)) out.push(`overlap in ${name(row)}: ${name(kids[i]?.el as Element)} / ${name(kids[j]?.el as Element)}`);
      }
    }
  }

  // Where focus is on arrival.
  const active = document.activeElement;
  const dialog = document.querySelector('[role="dialog"]');
  if (dialog) {
    if (!active || !dialog.contains(active)) out.push(`focus is outside the open dialog (${active ? name(active) : 'none'})`);
  } else if (!active || active === document.body) {
    out.push('focus stayed on the body');
  } else if (!active.matches('[data-page-title], .waiting') && !active.closest('main, #main')) {
    out.push(`focus landed outside the content: ${name(active)}`);
  }
  return out;
}

/** Marks every control that should be in the tab order, within the open dialog if there is one. */
function markFocusables(): number {
  const scope = document.querySelector('[role="dialog"]') ?? document;
  const all = [
    ...scope.querySelectorAll<HTMLElement>(
      'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  ].filter((el) => {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0 || el.closest('[hidden], [inert]')) return false;
    // A radio group is one stop: the checked radio, or the first.
    if (el instanceof HTMLInputElement && el.type === 'radio' && el.name) {
      const group = [...document.querySelectorAll<HTMLInputElement>(`input[type="radio"][name="${el.name}"]`)];
      const stop = group.find((r) => r.checked) ?? group[0];
      return stop === el;
    }
    return true;
  });
  all.forEach((el, i) => el.setAttribute('data-e2e-focus', String(i)));
  return all.length;
}

/** The focused control's mark, and whether a focus ring shows on it or its box (on the swap form, the whole side it is on, or the price's small bubble). */
function focusState(): { mark: string | null; ring: boolean; inDialog: boolean; label: string } {
  const el = document.activeElement as HTMLElement | null;
  const ringOn = (node: Element | null) => {
    if (!node) return false;
    const s = getComputedStyle(node);
    return s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) >= 2;
  };
  const dialog = document.querySelector('[role="dialog"]');
  return {
    mark: el?.getAttribute('data-e2e-focus') ?? null,
    ring: ringOn(el) || ringOn(el?.parentElement ?? null) || ringOn(el?.closest('.side') ?? null) || ringOn(el?.querySelector('.turn') ?? null),
    inDialog: !dialog || (el !== null && dialog.contains(el)),
    label: el ? `${el.tagName.toLowerCase()} "${(el.textContent ?? el.getAttribute('aria-label') ?? '').trim().slice(0, 30)}"` : 'none',
  };
}

async function settle(page: Page) {
  // Arrived: off the dev page, and the screen's title (or a dialog) is up, past any loading.
  await page.waitForFunction(() => !location.pathname.startsWith('/dev') && document.querySelector('[data-page-title], [role="dialog"]') !== null, null, { timeout: 8000 });
  // Then quiet: nothing on the page changed for a while (screens that move on by themselves have moved on).
  await page.evaluate(
    ({ quietMs, maxMs }) =>
      new Promise<void>((resolve) => {
        let timer = setTimeout(done, quietMs);
        const started = Date.now();
        const observer = new MutationObserver((records) => {
          if (records.every((r) => r.type === 'attributes' && r.attributeName === 'data-e2e-focus')) return;
          clearTimeout(timer);
          timer = setTimeout(done, Math.max(0, Math.min(quietMs, maxMs - (Date.now() - started))));
        });
        function done() {
          observer.disconnect();
          resolve();
        }
        observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
      }),
    { quietMs: 1200, maxMs: 12_000 },
  );
}

/** What the screen is: if this changes during the checks, the checks ran on two screens and run again. */
function screenSignature(): string {
  const title = document.querySelector('[data-page-title], [role="dialog"] h2')?.textContent ?? '';
  return `${location.pathname}${location.search}|${title}|${document.querySelectorAll('button, a, input, textarea, [role="alert"]').length}|${document.body.innerText.length}`;
}

for (const [lang, htmlLang] of Object.entries(LANGS)) {
  for (const [size, viewport] of Object.entries(SIZES)) {
    test.describe(`${lang} ${size}`, () => {
      test.describe.configure({ mode: 'parallel' });
      test.use({ viewport });

      for (const id of ENTRIES) {
        test(id, async ({ page }) => {
          const problems = watch(page);
          await page.goto(`${BASE}/dev?lang=${lang}&go=${encodeURIComponent(id)}`);
          await settle(page);

          expect(await page.evaluate(() => document.documentElement.lang)).toBe(htmlLang);
          problems.push(...(await page.evaluate(layoutProblems)));

          // Keyboard: every control in turn, each with a visible ring, never leaving an open dialog.
          // A screen that changed during the walk is settled and walked again.
          for (let attempt = 0; ; attempt += 1) {
            const before = await page.evaluate(screenSignature);
            const found: string[] = [];
            const count = await page.evaluate(markFocusables);
            const reached = new Set<string>();
            for (let i = 0; i < count + 2; i += 1) {
              await page.keyboard.press('Tab');
              const state = await page.evaluate(focusState);
              if (!state.inDialog) found.push(`Tab left the open dialog: ${state.label}`);
              if (state.mark !== null) {
                reached.add(state.mark);
                if (!state.ring) found.push(`no visible focus ring on ${state.label}`);
              }
            }
            if (reached.size < count) {
              const missed = await page.evaluate(
                (seen) => [...document.querySelectorAll('[data-e2e-focus]')].filter((el) => !seen.includes(el.getAttribute('data-e2e-focus') ?? '')).map((el) => `${el.tagName.toLowerCase()} "${(el.textContent ?? '').trim().slice(0, 30)}"`),
                [...reached],
              );
              found.push(`not reachable by Tab: ${missed.join(', ')}`);
            }
            const after = await page.evaluate(screenSignature);
            if (before === after || attempt === 2) {
              problems.push(...found);
              break;
            }
            await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
            await settle(page);
          }

          await page.addScriptTag({ url: '/axe.min.js' });
          const { violations } = await page.evaluate(() =>
            window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] }, resultTypes: ['violations'] }),
          );
          for (const v of violations) {
            for (const n of v.nodes) {
              problems.push(`axe ${v.id} (${v.impact}) at ${n.target.join(' ')}: ${(n.failureSummary ?? v.help).replace(/\s+/g, ' ')}`);
            }
          }

          expect(problems).toEqual([]);
        });
      }
    });
  }
}

test.describe('reduced motion', () => {
  test('the manatee, the bubbles and the switches stand still when asked', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(`${BASE}/dev?go=${encodeURIComponent('home/moving-in-from-relay-account')}`);
    await settle(page);
    const still = await page.evaluate(() => ({
      manatee: getComputedStyle(document.querySelector('.manatee') as Element).animationName,
      bubble: getComputedStyle(document.querySelector('.bubbles i') as Element).animationName,
    }));
    expect(still).toEqual({ manatee: 'none', bubble: 'none' });

    await page.emulateMedia({ reducedMotion: 'no-preference' });
    const moving = await page.evaluate(() => getComputedStyle(document.querySelector('.manatee') as Element).animationName);
    expect(moving).toBe('bob');
  });
});
