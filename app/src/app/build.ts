/**
 * The commit this build was made from, short, from the build's
 * VITE_BUILD_COMMIT; null for a local or development build, or anything that
 * is not a full commit hash.
 */
export function buildCommit(value: string | undefined = import.meta.env.VITE_BUILD_COMMIT): string | null {
  const sha = value?.trim().toLowerCase() ?? '';
  return /^[0-9a-f]{40}$/.test(sha) ? sha.slice(0, 7) : null;
}
