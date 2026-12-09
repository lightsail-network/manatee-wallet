import { GITHUB_URL } from './paths';

/** The commit this build was made from, when known: a full git hash. */
export interface BuildCommit {
  readonly short: string;
  readonly url: string;
}

/** From the build's VITE_BUILD_COMMIT; null for a local or development build, or anything that is not a commit hash. */
export function buildCommit(value: string | undefined = import.meta.env.VITE_BUILD_COMMIT): BuildCommit | null {
  const sha = value?.trim().toLowerCase() ?? '';
  if (!/^[0-9a-f]{40}$/.test(sha)) return null;
  return { short: sha.slice(0, 7), url: `${GITHUB_URL}/commit/${sha}` };
}
