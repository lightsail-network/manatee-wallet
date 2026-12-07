/** API.md lists exactly the package's exports, no more and no fewer. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as chain from '../../src/index.ts';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

function exportedNames(): Set<string> {
  const index = read('../../src/index.ts');
  const names = new Set<string>();
  for (const m of index.matchAll(/export \* from '(\.\/[^']+)'/g)) {
    const src = read(`../../src/${m[1]!.slice(2)}`);
    for (const d of src.matchAll(
      /^export (?:declare )?(?:async )?(?:function|const|class|type|interface|let)\s+([A-Za-z_$][\w$]*)/gm,
    )) {
      names.add(d[1]!);
    }
  }
  for (const m of index.matchAll(/export \{([^}]*)\} from/g)) {
    for (const n of m[1]!.split(',')) names.add(n.trim());
  }
  return names;
}

function documentedNames(): Set<string> {
  const names = new Set<string>();
  for (const line of read('../../API.md').split('\n')) {
    if (!line.startsWith('- ')) continue;
    const head = line.split(' — ')[0]!;
    for (const m of head.matchAll(/`([A-Za-z_$][\w$]*)/g)) names.add(m[1]!);
  }
  return names;
}

describe('API.md', () => {
  it('documents every export and nothing else', () => {
    const exported = exportedNames();
    const documented = documentedNames();
    expect([...exported].filter((n) => !documented.has(n)).sort(), 'exported but not in API.md').toEqual([]);
    expect([...documented].filter((n) => !exported.has(n)).sort(), 'in API.md but not exported').toEqual([]);
  });

  it('finds every runtime export by scanning the sources', () => {
    const exported = exportedNames();
    expect(Object.keys(chain).filter((n) => !exported.has(n))).toEqual([]);
  });
});
