// Compares two directories of PNGs with the same names, pixel by pixel:
//
//   npm run pictures:compare -- <before> <after> <differences>
//
// Prints what differs and fails if anything does. For each pair that differs,
// <differences> gets a picture of the same name: before, after, and after
// again, faded, with the pixels that differ in red.

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { chromium } from '@playwright/test';

const [before, after, differences] = process.argv.slice(2);
if (!differences) {
  console.error('Usage: npm run pictures:compare -- <before> <after> <differences>');
  process.exit(2);
}
if (existsSync(differences) && readdirSync(differences).length > 0) {
  console.error(`${differences} is not empty`);
  process.exit(2);
}

const pictures = (directory) => new Set(readdirSync(directory, { recursive: true }).filter((name) => name.endsWith('.png')));
const [old, now] = [pictures(before), pictures(after)];
const names = [...old.union(now)].sort();
if (names.length === 0) {
  console.error('No pictures to compare');
  process.exit(2);
}

/** In a page, whose canvas reads and writes PNGs: how many pixels differ, and the picture that shows them. */
async function difference(sources) {
  const images = await Promise.all(
    sources.map(async (source) => {
      const image = new Image();
      image.src = `data:image/png;base64,${source}`;
      await image.decode();
      return image;
    }),
  );
  const width = Math.max(...images.map((i) => i.width));
  const height = Math.max(...images.map((i) => i.height));
  const canvas = document.createElement('canvas');
  canvas.width = width * 3;
  canvas.height = height;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  images.forEach((image, i) => context.drawImage(image, width * i, 0));
  // Where one picture is larger, the other has transparent pixels, which differ from any drawn one.
  const [a, b] = images.map((_, i) => new Uint32Array(context.getImageData(width * i, 0, width, height).data.buffer));

  context.globalAlpha = 0.2;
  context.drawImage(images[1], width * 2, 0);
  const marked = context.getImageData(width * 2, 0, width, height);
  const pixels = new Uint32Array(marked.data.buffer);
  let count = 0;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] === b[i]) continue;
    count += 1;
    pixels[i] = 0xff0000ff; // Red: the bytes are A, B, G, R.
  }
  context.putImageData(marked, width * 2, 0);
  return { count, picture: count > 0 ? canvas.toDataURL('image/png').split(',')[1] : '' };
}

const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage();
let differing = 0;
let missing = 0;
for (const name of names) {
  if (!old.has(name) || !now.has(name)) {
    missing += 1;
    console.log(`${name}: only in ${old.has(name) ? before : after}`);
    continue;
  }
  const files = [before, after].map((directory) => readFileSync(join(directory, name)));
  if (files[0].equals(files[1])) continue;
  const { count, picture } = await page.evaluate(difference, files.map((file) => file.toString('base64')));
  if (count === 0) continue;
  differing += 1;
  console.log(`${name}: ${count} pixels differ`);
  const target = join(differences, name);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, Buffer.from(picture, 'base64'));
}
await browser.close();

console.log(`${names.length} pictures: ${differing} differ, ${missing} on one side only`);
if (differing + missing > 0) process.exitCode = 1;
