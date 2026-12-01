// @vitest-environment jsdom
//
// The "Widen tables" button only exists where it would change something: a wide screen and a table that does
// not fit the reading column. The choice is one setting shared by every docs table.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, type VueWrapper } from '@vue/test-utils';
import { h, nextTick } from 'vue';
import DocsTableScroll from './DocsTableScroll.vue';
import { useDocsWideTables } from '../../composables/useDocsWideTables';
import { createTestI18n } from '../../test/i18n';
import enDocs from '../../i18n/locales/en/docs.json';

const COLUMN = 800;
let screenIsWide = true;
let naturalTableWidth = 1000;
const mounted: VueWrapper[] = [];

async function mountTable(): Promise<VueWrapper> {
  const wrapper = mount(DocsTableScroll, {
    slots: { default: () => h('table', [h('tbody', [h('tr', [h('td', 'Name'), h('td', 'Cost')])])]) },
    global: { plugins: [createTestI18n({ docs: enDocs })] },
    attachTo: document.body,
  });
  mounted.push(wrapper);
  await nextTick();
  return wrapper;
}

describe('DocsTableScroll', () => {
  beforeEach(() => {
    localStorage.clear();
    useDocsWideTables().setEnabled(false);
    screenIsWide = true;
    naturalTableWidth = 1000;
    vi.stubGlobal(
      'matchMedia',
      (query: string) =>
        ({ matches: query.includes('1024px') && screenIsWide, addEventListener: vi.fn(), removeEventListener: vi.fn() }) as unknown as MediaQueryList,
    );
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(COLUMN);
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(() => naturalTableWidth);
  });

  afterEach(() => {
    mounted.splice(0).forEach((w) => w.unmount());
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('offers the button when the table is wider than the column on a wide screen', async () => {
    const wrapper = await mountTable();
    expect(wrapper.find('[data-testid=docs-wide-tables-toggle]').text()).toBe('Widen tables');
  });

  it('offers no button when the table fits the column', async () => {
    naturalTableWidth = COLUMN;
    expect((await mountTable()).find('[data-testid=docs-wide-tables-toggle]').exists()).toBe(false);
  });

  it('offers no button below 1024px, even for a table that overflows', async () => {
    screenIsWide = false;
    expect((await mountTable()).find('[data-testid=docs-wide-tables-toggle]').exists()).toBe(false);
  });

  it('does not widen a table that fits, even with the setting on', async () => {
    naturalTableWidth = COLUMN;
    useDocsWideTables().setEnabled(true);
    expect((await mountTable()).find('[data-testid=docs-table-scroll]').classes()).not.toContain('wide');
  });

  it('pins the name column only while the table actually scrolls', async () => {
    let contentWidth = COLUMN;
    vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(() => contentWidth);
    expect((await mountTable()).find('[data-testid=docs-table-scroll]').classes()).not.toContain('scrollable');

    contentWidth = COLUMN + 200;
    expect((await mountTable()).find('[data-testid=docs-table-scroll]').classes()).toContain('scrollable');
  });

  it('flips the wide class and aria-pressed on click, and stores the choice', async () => {
    const wrapper = await mountTable();
    const button = wrapper.find('[data-testid=docs-wide-tables-toggle]');
    const scroller = wrapper.find('[data-testid=docs-table-scroll]');
    expect(button.attributes('aria-pressed')).toBe('false');
    expect(scroller.classes()).not.toContain('wide');

    await button.trigger('click');
    expect(button.attributes('aria-pressed')).toBe('true');
    expect(button.text()).toBe('Narrow tables');
    expect(scroller.classes()).toContain('wide');
    expect(localStorage.getItem('docs.wideTables')).toBe('1');

    await button.trigger('click');
    expect(scroller.classes()).not.toContain('wide');
    expect(localStorage.getItem('docs.wideTables')).toBeNull();
  });

  it('widens every table on the page together', async () => {
    const first = await mountTable();
    const second = await mountTable();
    await first.find('[data-testid=docs-wide-tables-toggle]').trigger('click');

    expect(second.find('[data-testid=docs-table-scroll]').classes()).toContain('wide');
    expect(second.find('[data-testid=docs-wide-tables-toggle]').text()).toBe('Narrow tables');
  });
});
