/** The `islands=<ids>` query pair every push stream and world read of one set carries (an empty set is `islands=`). */
export function islandsQuery(ids: readonly string[]): string {
  return `islands=${ids.map((id) => encodeURIComponent(id)).join(',')}`;
}

/** `path` with the `islands` query appended; `ids` undefined leaves it unchanged. */
export function withIslands(path: string, ids: readonly string[] | undefined): string {
  if (!ids) return path;
  return `${path}${path.includes('?') ? '&' : '?'}${islandsQuery(ids)}`;
}
