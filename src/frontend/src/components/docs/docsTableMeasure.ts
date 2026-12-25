// Measures the docs pages' tables together. A table's natural width needs a style write and a layout read, so tables that measure
// themselves one after the other cost two layouts of the whole page each (the tech tree page has dozens). Here every table that has to be
// measured at the same moment writes first, then all are read.

export interface MeasuredTable {
  /** The reading column's width is this element's. */
  column: HTMLElement;
  scroller: HTMLElement;
  table: HTMLElement;
  apply: (size: DocsTableSize) => void;
}

export interface DocsTableSize {
  /** The table does not fit the reading column, however wide its box is now. */
  overflowing: boolean;
  scroll: DocsTableScrollState;
}

export interface DocsTableScrollState {
  scrollable: boolean;
  scrolled: boolean;
  moreRight: boolean;
}

export function readScrollState(el: HTMLElement): DocsTableScrollState {
  const { scrollLeft, scrollWidth, clientWidth } = el;
  return { scrollable: scrollWidth > clientWidth + 1, scrolled: scrollLeft > 0, moreRight: scrollLeft + clientWidth < scrollWidth - 1 };
}

/** Two layouts for all of `tables`: one with every table at its natural width (as narrow as its content lets it get), one as they are. */
export function measureDocsTables(tables: Iterable<MeasuredTable>): void {
  const batch = [...tables];
  const previous = batch.map(({ table }) => table.style.width);
  for (const { table } of batch) table.style.width = 'min-content';
  const natural = batch.map(({ table }) => table.offsetWidth);
  batch.forEach(({ table }, i) => (table.style.width = previous[i]!));
  const sizes = batch.map(({ column, scroller }, i) => ({ overflowing: natural[i]! > column.clientWidth + 1, scroll: readScrollState(scroller) }));
  batch.forEach(({ apply }, i) => apply(sizes[i]!));
}

const byElement = new Map<Element, MeasuredTable>();
let observer: ResizeObserver | null = null;
let queued: Set<MeasuredTable> | null = null;

/** Measures `table` with everything else asked for in the same turn, before the browser paints. */
export function requestDocsTableMeasure(table: MeasuredTable): void {
  if (queued) {
    queued.add(table);
    return;
  }
  queued = new Set([table]);
  queueMicrotask(() => {
    const batch = queued!;
    queued = null;
    measureDocsTables([...batch].filter((t) => t.table.isConnected));
  });
}

/** Measures `table` whenever its column, its scroller or the table itself changes size, starting now. Returns the stop function. */
export function watchDocsTable(table: MeasuredTable): () => void {
  if (typeof ResizeObserver === 'undefined') {
    requestDocsTableMeasure(table);
    return () => {};
  }
  // One observer for all: its callback gets every element that changed in a frame at once. It also reports each element it starts observing.
  observer ??= new ResizeObserver((entries) => {
    const changed = new Set<MeasuredTable>();
    for (const { target } of entries) {
      const watched = byElement.get(target);
      if (watched) changed.add(watched);
    }
    measureDocsTables(changed);
  });
  const elements = [table.column, table.scroller, table.table];
  for (const el of elements) {
    byElement.set(el, table);
    observer.observe(el);
  }
  return () => {
    for (const el of elements) {
      byElement.delete(el);
      observer?.unobserve(el);
    }
  };
}
