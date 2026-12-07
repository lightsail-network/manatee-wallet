// Comparing a _headers file's Content-Security-Policy with a page's meta tag.
// Plain TypeScript with no imports, so both the build check (Node) and the
// tests (Vitest) use it.

export function directives(policy: string): Map<string, string> {
  return new Map(
    policy
      .split(';')
      .map((d) => d.trim().replace(/\s+/g, ' '))
      .filter(Boolean)
      .map((d): [string, string] => [d.split(' ')[0] ?? d, d]),
  );
}

/** The Content-Security-Policy set for every path ("/*"). */
export function headerPolicy(headersText: string): string | null {
  let inRoot = false;
  for (const line of headersText.split('\n')) {
    if (!line.startsWith(' ') && line.trim()) inRoot = line.trim() === '/*';
    const m = /^\s+Content-Security-Policy:\s*(.+)$/.exec(line);
    if (m?.[1] && inRoot) return m[1];
  }
  return null;
}

export function metaPolicy(html: string): string | null {
  return /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(html)?.[1] ?? null;
}

/**
 * Problems; empty when the header is the meta tag's policy, directive for
 * directive, plus frame-ancestors 'none' (a meta tag cannot carry it).
 */
export function compare(header: string | null, meta: string | null): string[] {
  if (!header) return ['no Content-Security-Policy for /* in _headers'];
  if (!meta) return ['no Content-Security-Policy meta tag'];
  const h = directives(header);
  const m = directives(meta);
  const problems: string[] = [];
  if (h.get('frame-ancestors') !== "frame-ancestors 'none'") problems.push("header lacks frame-ancestors 'none'");
  h.delete('frame-ancestors');
  for (const [name, value] of h) if (m.get(name) !== value) problems.push(`${name}: header "${value}", meta "${m.get(name) ?? 'missing'}"`);
  for (const [name, value] of m) if (!h.has(name)) problems.push(`${name}: only in the meta tag ("${value}")`);
  return problems;
}
