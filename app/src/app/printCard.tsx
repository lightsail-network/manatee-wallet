import { useEffect, useLayoutEffect } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { RecoveryCard, type CardInput } from '../design/components/RecoveryCard';
import { LOCALES } from '../i18n';

/**
 * Printing the blank recovery card. The card is made from the wallet address,
 * the network and the language only (CardInput); the words never reach it.
 *
 * Desktop browsers print it from its own document in a hidden iframe, once
 * its fonts are in. Phones cannot be trusted with that: iOS Safari prints the
 * whole page instead of the frame, and Chrome on Android has done the same.
 * There the card is put in a host beside #root, and the page itself is
 * printed with html.print-card, which hides the app and shows only the card
 * (card.css). The page prints right inside the tap, as iOS wants for
 * window.print(). A new tab was the other way, but it needs a route or the
 * address in a URL, and in an installed app a new tab leaves the app.
 */
export function printBlankCard(input: CardInput): void {
  // A fresh object of the three fields, whatever the caller's object held.
  const card: CardInput = { address: input.address, network: input.network, locale: input.locale };
  if (printsInPage()) printInPage(card);
  else void printInFrame(card);
}

/** iPhone, iPad (iPadOS calls itself a Mac with a touch screen) and Android. */
export function printsInPage(nav: Pick<Navigator, 'userAgent' | 'maxTouchPoints'> = navigator): boolean {
  return /Android|iPhone|iPad|iPod/i.test(nav.userAgent) || (/Macintosh/.test(nav.userAgent) && nav.maxTouchPoints > 1);
}

const WEIGHTS = ['500', '700', '800'];
const fontsFor = (fonts: FontFaceSet) => WEIGHTS.map((w) => `${w} 12pt "M PLUS Rounded 1c"`).filter((font) => !fonts.check(font));

// ---------- Desktop: a hidden iframe ----------

let preparing = false;
let lastFrame: { remove: () => void } | null = null;

async function printInFrame(card: CardInput): Promise<void> {
  if (preparing) return;
  preparing = true;
  // A frame left from an earlier print whose dialog never said it closed.
  lastFrame?.remove();
  const frame = document.createElement('iframe');
  frame.className = 'card-frame';
  frame.setAttribute('aria-hidden', 'true');
  frame.tabIndex = -1;
  frame.title = LOCALES[card.locale].card.title;
  document.body.append(frame);
  let root: Root | null = null;
  const remove = () => {
    if (lastFrame === handle) lastFrame = null;
    root?.unmount();
    root = null;
    frame.remove();
  };
  const handle = { remove };
  lastFrame = handle;
  try {
    const win = frame.contentWindow;
    const doc = frame.contentDocument;
    if (!win || !doc) return remove();
    // A standards-mode document of its own, under the page's policy.
    doc.open();
    doc.write('<!doctype html><html><head><meta charset="utf-8"></head><body></body></html>');
    doc.close();
    doc.documentElement.className = 'card-doc';
    doc.documentElement.lang = LOCALES[card.locale].locale;
    doc.title = LOCALES[card.locale].card.title;
    // The app's own stylesheets (card.css is in them); printing waits until they are in.
    const loads: Promise<unknown>[] = [];
    for (const sheet of document.head.querySelectorAll('link[rel="stylesheet"], style')) {
      const copy = doc.importNode(sheet, true);
      if (copy.tagName === 'LINK') {
        loads.push(
          new Promise((resolve) => {
            copy.addEventListener('load', resolve);
            copy.addEventListener('error', resolve);
          }),
        );
      }
      doc.head.append(copy);
    }
    const host = doc.body.appendChild(doc.createElement('div'));
    const mounted = createRoot(host);
    root = mounted;
    flushSync(() => mounted.render(<RecoveryCard {...card} />));
    await Promise.all(loads);
    // Laid out first, so the fonts it uses are being fetched; then all of them in.
    host.getBoundingClientRect();
    if (doc.fonts) {
      await Promise.all(fontsFor(doc.fonts).map((font) => doc.fonts.load(font)));
      await doc.fonts.ready;
    }
    win.addEventListener('afterprint', () => setTimeout(remove, 0), { once: true });
    win.focus();
    win.print();
  } catch {
    remove();
  } finally {
    preparing = false;
  }
}

// ---------- Phones: the page itself, showing only the card ----------

let pageRoot: { host: HTMLElement; root: Root } | null = null;

function printInPage(card: CardInput): void {
  if (!pageRoot) {
    const host = document.createElement('div');
    host.className = 'card-host';
    document.body.append(host);
    pageRoot = { host, root: createRoot(host) };
  }
  const { root } = pageRoot;
  flushSync(() => root.render(<RecoveryCard {...card} />));
  document.documentElement.classList.add('print-card');
  // In the tap, as iOS wants: the fonts were asked for when the button showed (usePrintCard).
  window.print();
}

/** Takes the phone's card out of the page and leaves print to the screens again. */
function forgetPageCard(): void {
  document.documentElement.classList.remove('print-card');
  if (!pageRoot) return;
  const { host, root } = pageRoot;
  pageRoot = null;
  // Not during a render of the app.
  queueMicrotask(() => {
    root.unmount();
    host.remove();
  });
}

/**
 * For a screen with a "Print a blank card" button: on phones, the card's
 * fonts are fetched ahead so the print in the tap has them; leaving the
 * screen takes the card out of the page. The card stays until then, since a
 * phone's print sheet may lay the page out after window.print() returns.
 */
export function usePrintCard(): void {
  useEffect(() => {
    if (printsInPage() && typeof document.fonts?.load === 'function') for (const font of fontsFor(document.fonts)) void document.fonts.load(font);
    return forgetPageCard;
  }, []);
}

/** For a screen that shows or takes recovery words: printing it gives a blank page. */
export function usePrintNothing(on = true): void {
  // A layout effect: marked as the screen commits, before it is ever drawn, so
  // there is no moment in which printing could take the words.
  useLayoutEffect(() => {
    if (!on) return;
    document.documentElement.classList.add('print-nothing');
    return () => document.documentElement.classList.remove('print-nothing');
  }, [on]);
}
