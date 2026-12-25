import { describe, expect, it, vi } from 'vitest';
import { measureDocsTables, type MeasuredTable } from './docsTableMeasure';

/** Tables of the given natural widths in an 800px column, and a log of the layouts reading them costs. */
function page(naturalWidths: number[]) {
  let dirty = true;
  const layouts = { count: 0 };
  const read = <T>(value: () => T) => {
    if (dirty) layouts.count++;
    dirty = false;
    return value();
  };
  const tables = naturalWidths.map((natural) => {
    let width = '';
    const style = {
      get width() {
        return width;
      },
      set width(value: string) {
        width = value;
        dirty = true;
      },
    };
    return {
      column: { get clientWidth() { return read(() => 800); } },
      scroller: { get clientWidth() { return read(() => 800); }, get scrollWidth() { return read(() => Math.max(800, natural)); }, get scrollLeft() { return read(() => 0); } },
      table: { style, get offsetWidth() { return read(() => (width === 'min-content' ? natural : 800)); } },
      apply: vi.fn(),
    };
  });
  return { tables: tables as unknown as (MeasuredTable & { apply: ReturnType<typeof vi.fn> })[], layouts };
}

describe('measureDocsTables', () => {
  it('tells each table whether it fits the column, and leaves its width as it was', () => {
    const { tables } = page([1000, 600]);
    measureDocsTables(tables);
    expect(tables[0]!.apply).toHaveBeenCalledExactlyOnceWith({ overflowing: true, scroll: { scrollable: true, scrolled: false, moreRight: true } });
    expect(tables[1]!.apply).toHaveBeenCalledExactlyOnceWith({ overflowing: false, scroll: { scrollable: false, scrolled: false, moreRight: false } });
    expect(tables.map((t) => t.table.style.width)).toEqual(['', '']);
  });

  it('costs two layouts however many tables there are', () => {
    const { tables, layouts } = page(Array.from({ length: 40 }, () => 1000));
    measureDocsTables(tables);
    expect(layouts.count).toBe(2);
  });
});
