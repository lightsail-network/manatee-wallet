// The blank recovery card in a real browser, against the development testnet
// build that screens.spec.ts walks (vite preview on :5174, its
// Content-Security-Policy in force; see playwright.config.ts):
// - a screen with recovery words prints nothing of the app;
// - desktop browsers print the card from a hidden iframe, phones from the
//   page itself showing only the card; neither holds a word of the code,
//   and the policy blocks nothing on the way;
// - the card is one page on A4 and on Letter (PDF page count in Chromium,
//   and in every browser its height in print against both papers).

import { expect, test, type Browser, type Page } from '@playwright/test';
import { devEntryId } from '../src/screens/dev/entries';

const BASE = 'http://localhost:5174';
const MM = 96 / 25.4;
/** The page box less the 12 mm @page margin: A4 210 × 297 mm, Letter 215.9 × 279.4 mm. */
const PAPERS = { A4: { width: 186, height: 273 }, Letter: { width: 191.9, height: 255.4 } } as const;
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const SCREENS = {
  create: { id: devEntryId('Save your recovery code', 'Words shown'), title: { en: 'Save your recovery code', zhHans: '保存恢复码' } },
  replace: { id: devEntryId('Recovery code', 'New words'), title: { en: 'Write these 24 words down', zhHans: '把这 24 个单词抄下来' } },
} as const;
const PRINT = { en: 'Print a blank card', zhHans: '打印空白恢复卡' } as const;

/** Console errors and warnings, failed requests: a blocked frame, stylesheet or font shows here. */
function watch(page: Page): string[] {
  const problems: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') problems.push(`console ${m.type()}: ${m.text()}`);
  });
  page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
  page.on('requestfailed', (r) => problems.push(`request failed: ${r.url()}`));
  return problems;
}

async function open(page: Page, screen: keyof typeof SCREENS, lang: 'en' | 'zhHans'): Promise<string[]> {
  await page.goto(`${BASE}/dev?lang=${lang}&go=${encodeURIComponent(SCREENS[screen].id)}`);
  await expect(page.getByRole('heading', { name: SCREENS[screen].title[lang] })).toBeVisible();
  await expect(page.locator('ol.words li').first()).not.toHaveText(/•/);
  const words = await page.locator('ol.words li').allTextContents();
  expect(words).toHaveLength(24);
  return words;
}

/** The card's height in mm when laid out for print at each paper's width. */
async function heights(page: Page, selector: string): Promise<Record<keyof typeof PAPERS, number>> {
  await page.emulateMedia({ media: 'print' });
  const out = { A4: 0, Letter: 0 };
  for (const [paper, size] of Object.entries(PAPERS) as [keyof typeof PAPERS, { width: number; height: number }][]) {
    await page.setViewportSize({ width: Math.floor(size.width * MM), height: Math.floor(size.height * MM) });
    out[paper] = (await page.locator(selector).boundingBox())!.height / MM;
  }
  return out;
}

function expectOnePage(h: Record<keyof typeof PAPERS, number>) {
  for (const paper of Object.keys(PAPERS) as (keyof typeof PAPERS)[]) expect(h[paper], `${paper}: ${h[paper].toFixed(1)} mm`).toBeLessThanOrEqual(PAPERS[paper].height);
}

async function pdfPages(page: Page, format: 'A4' | 'Letter'): Promise<number> {
  const pdf = await page.pdf({ format, margin: { top: '12mm', bottom: '12mm', left: '12mm', right: '12mm' } });
  return pdf.toString('latin1').match(/\/Type\s*\/Page(?!s)/g)?.length ?? 0;
}

const wordsIn = (markup: string, words: string[]) => words.filter((w) => new RegExp(`\\b${w}\\b`, 'i').test(markup));

async function phone(browser: Browser) {
  const context = await browser.newContext({ userAgent: IPHONE, viewport: { width: 390, height: 844 } });
  // The print sheet itself is the browser's: only that it was asked for is counted.
  await context.addInitScript(() => {
    (window as unknown as { printed: number }).printed = 0;
    window.print = () => void ((window as unknown as { printed: number }).printed += 1);
  });
  return context;
}

test.describe('the blank recovery card', () => {
  test('a words screen prints nothing of the app', async ({ page }) => {
    for (const screen of ['create', 'replace'] as const) {
      await page.emulateMedia({ media: 'screen' });
      await open(page, screen, 'en');
      await page.emulateMedia({ media: 'print' });
      expect(await page.locator('#root').evaluate((el) => getComputedStyle(el).display)).toBe('none');
    }
  });

  for (const lang of ['en', 'zhHans'] as const) {
    test(`desktop: printed from a hidden iframe, one page (${lang})`, async ({ page, browserName }) => {
      const problems = watch(page);
      const words = await open(page, 'create', lang);
      const address = (await page.locator('.keep-addr .addr-text').textContent())!;
      // The frame's own print, caught as soon as the frame is in the page.
      await page.evaluate(() => {
        new MutationObserver(() => {
          const frame = document.querySelector<HTMLIFrameElement>('iframe.card-frame');
          if (!frame?.contentWindow) return;
          frame.contentWindow.print = () => {
            const doc = frame.contentDocument!;
            (window as unknown as { card: object }).card = {
              html: doc.documentElement.outerHTML,
              sheets: doc.styleSheets.length,
              font: doc.fonts.check('800 12pt "M PLUS Rounded 1c"'),
            };
          };
        }).observe(document.body, { childList: true });
      });
      await page.getByRole('button', { name: PRINT[lang] }).click();
      const card = (await (await page.waitForFunction(() => (window as unknown as { card?: { html: string; sheets: number; font: boolean } }).card)).jsonValue()) as {
        html: string;
        sheets: number;
        font: boolean;
      };
      expect(card.sheets).toBeGreaterThan(0);
      expect(card.font).toBe(true);
      expect(card.html).toContain(`aria-label="${address}"`);
      expect(card.html).not.toContain(lang === 'en' ? 'Testnet' : '测试网');
      expect(card.html).toContain('recovery.manateewallet.com');
      expect(card.html).toContain(lang === 'en' ? '>Date<' : '>日期<');
      expect(wordsIn(card.html, words)).toEqual([]);
      expect(problems).toEqual([]);

      // The frame's document on a page of its own, to lay it out for print.
      await page.route(`${BASE}/card-check`, (route) => route.fulfill({ contentType: 'text/html', body: `<!doctype html>${card.html}` }));
      await page.goto(`${BASE}/card-check`);
      await page.evaluate(() => document.fonts.ready);
      expectOnePage(await heights(page, '.rc'));
      if (browserName === 'chromium') {
        expect(await pdfPages(page, 'A4')).toBe(1);
        expect(await pdfPages(page, 'Letter')).toBe(1);
      }
    });

    test(`phone: printed from the page showing only the card, one page (${lang})`, async ({ browser, browserName }) => {
      const context = await phone(browser);
      const page = await context.newPage();
      const problems = watch(page);
      for (const screen of ['create', 'replace'] as const) {
        await page.emulateMedia({ media: 'screen' });
        await page.setViewportSize({ width: 390, height: 844 });
        const words = await open(page, screen, lang);
        await page.getByRole('button', { name: PRINT[lang] }).click();
        expect(await page.evaluate(() => (window as unknown as { printed: number }).printed)).toBe(1);
        expect(await page.evaluate(() => document.documentElement.classList.contains('print-card'))).toBe(true);
        expect(wordsIn(await page.locator('.card-host').innerHTML(), words)).toEqual([]);
        await expect(page.locator('.card-host .rc-date')).toHaveText(lang === 'en' ? 'Date' : '日期');
        await expect(page.locator('.card-host .rc-tool b')).toHaveText('recovery.manateewallet.com');
        await expect(page.locator('.card-host .rc-lines li')).toHaveCount(24);

        const h = await heights(page, '.card-host .rc');
        expectOnePage(h);
        // Safari may use larger margins than @page. Preserve the previous
        // phone layout's ~218 mm height on both papers, even on tall A4.
        expect(Math.max(h.A4, h.Letter)).toBeLessThanOrEqual(220);
        expect(await page.locator('#root').evaluate((el) => getComputedStyle(el).display)).toBe('none');
        if (browserName === 'chromium') {
          expect(await pdfPages(page, 'A4')).toBe(1);
          expect(await pdfPages(page, 'Letter')).toBe(1);
        }
      }
      expect(problems).toEqual([]);
      await context.close();
    });
  }
});
