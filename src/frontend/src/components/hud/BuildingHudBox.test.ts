// @vitest-environment jsdom
//
// The building box with army lines at its foot: which rows it drops to stay within its max-height. jsdom lays nothing out, so the
// test hands every part its height on screen (the marker scaled 2x) and the box its layout height.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h, type PropType } from 'vue';
import { mount, type VueWrapper } from '@vue/test-utils';
import BuildingHudBox from './BuildingHudBox.vue';
import type { HudRow } from '../../lib/hud/buildingHud';
import type { ArmyHudLine } from '../../lib/hud/armyHud';
import { createTestI18n } from '../../test/i18n';
import enHud from '../../i18n/locales/en/hud.json';
import enCatalogue from '../../i18n/locales/en/catalogue.json';

const SCALE = 2;
const ROWS: HudRow[] = [
  { kind: 'upgrade', state: 'ready', crown: false, requirements: [], moreCount: 0, premiumHint: false },
  { kind: 'training', slotsUsed: 1, slotsMax: 5, current: { unit: 'spearman', count: 3, secondsLeft: 50, totalSeconds: 100, progress: 0.5 } },
  { kind: 'production', production: [{ resource: 'wood', perHour: 40 }] },
];
const MARCHING: ArmyHudLine = {
  id: 'a',
  color: '#3f7fe8',
  chips: [{ unit: 'spearman', count: 14 }],
  more: 0,
  total: 14,
  march: { secondsLeft: 252, progress: 0.4 },
  moving: true,
};

/** Box px: a plain line 14, a line with its bar 21. */
function heightOf(el: Element): number {
  if (el.classList.contains('hud-host')) return 50;
  if (!el.classList.contains('hud-slot')) return 0;
  return el.querySelector('.hud-q, .hud-bar') ? 21 : 14;
}

describe('BuildingHudBox with army lines', () => {
  let wrapper: VueWrapper | undefined;
  afterEach(() => {
    wrapper?.unmount();
    vi.restoreAllMocks();
  });

  function mountIn(maxHeight: number, rows: HudRow[], army: ArmyHudLine[] | null) {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return { height: heightOf(this) * SCALE } as DOMRect;
    });
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return heightOf(this);
    });
    // The marker's box: its max-height is the dial's height, 4 px padding and a 1 px border above and below.
    const Host = defineComponent({
      props: { army: { type: Array as PropType<ArmyHudLine[] | null>, default: null } },
      setup: (p) => () =>
        h(
          'div',
          { class: 'hud-host', style: `max-height: ${maxHeight}px; padding: 4px 0; border-top: 1px solid; border-bottom: 1px solid;` },
          [h(BuildingHudBox, { rows, tier: 'near', army: p.army })],
        ),
    });
    wrapper = mount(Host, {
      props: { army },
      attachTo: document.body,
      global: { plugins: [createTestI18n({ hud: enHud, catalogue: enCatalogue })] },
    });
    return wrapper;
  }

  const dropped = (w: VueWrapper) => w.findAll('.hud-slot').slice(0, ROWS.length).map((s) => s.classes('hud-slot--dropped'));

  it('drops the rows that no longer fit beside the army line, and still tries the ones after them', async () => {
    // 60 - 10 = 50 px inside: the army line with its bar (21) and the upgrade row (14) leave 15, too little for the training row
    // with its bar (21) but enough for the production row (14).
    const w = mountIn(60, ROWS, [MARCHING]);
    await w.vm.$nextTick();
    expect(dropped(w)).toEqual([false, true, false]);
    expect(w.get('[data-testid="hud-army-line"] .hud-eta').text()).toBe('4:12');
  });

  it('keeps every row without an army, and gets them back when the army leaves', async () => {
    const w = mountIn(60, ROWS, [MARCHING]);
    await w.vm.$nextTick();
    await w.setProps({ army: null });
    await w.vm.$nextTick();
    expect(dropped(w)).toEqual([false, false, false]);
    expect(w.find('[data-testid="hud-army"]').exists()).toBe(false);
  });

  it('keeps every row that fits', async () => {
    const w = mountIn(100, ROWS, [MARCHING]);
    await w.vm.$nextTick();
    expect(dropped(w)).toEqual([false, false, false]);
  });
});
