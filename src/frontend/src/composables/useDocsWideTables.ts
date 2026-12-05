import { createStoredFlag } from './storedFlag';

// "Widen tables" on the docs pages: one per-browser choice shared by every docs table (DocsTableScroll), so all
// tables of a page widen together. Open to every player.
const flag = createStoredFlag('docs.wideTables');

export function useDocsWideTables() {
  return flag;
}
