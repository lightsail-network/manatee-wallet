/**
 * Writes spec/vectors/*.json. Run with `npm run vectors` (plain Node 22.18+,
 * no build step). The tests fail if the committed files differ from this output.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildVectors, serialiseVectors } from './vectors.ts';

export const VECTORS_DIR = join(import.meta.dirname, '..', '..', '..', 'spec', 'vectors');

mkdirSync(VECTORS_DIR, { recursive: true });
for (const [name, content] of Object.entries(buildVectors())) {
  writeFileSync(join(VECTORS_DIR, name), serialiseVectors(content));
  console.log(`wrote spec/vectors/${name}`);
}
