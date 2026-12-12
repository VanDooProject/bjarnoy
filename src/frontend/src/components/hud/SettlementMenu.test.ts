// @vitest-environment jsdom
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import SettlementMenu from './SettlementMenu.vue';
import { useWorldStore } from '../../stores/world';
import { useAuthStore } from '../../stores/auth';
import { __resetPhoneLayersForTest } from '../../composables/usePhoneLayer';
import { createTestI18n } from '../../test/i18n';
import enHud from '../../i18n/locales/en/hud.json';
import enCommon from '../../i18n/locales/en/common.json';
import type { BuildOrderResponse, SettlementSummary } from '../../api/types';

const mounted: { unmount: () => void }[] = [];

function summary(id: string, name: string, islandId: string, longhouseLevel: number, opts: { realmId?: string; isBeachCamp?: boolean } = {}): SettlementSummary {
  return { id, realmId: opts.realmId ?? id, name, ownerName: 'Ulf', q: 0, r: 0, longhouseLevel, islandId, mine: true, isBeachCamp: opts.isBeachCamp ?? false } as SettlementSummary;
}
const order = (state: 'building' | 'waiting', building: string, targetLevel: number, completesInSeconds: number | null): BuildOrderResponse =>
  ({ id: `${building}${targetLevel}`, q: 0, r: 0, building, kind: 'build', targetLevel, state, slotCost: 1, completesAtGameTime: null, completesInSeconds, totalSeconds: 100 }) as BuildOrderResponse;

function mountMenu(touch = false) {
  const wrapper = mount(SettlementMenu, {
    props: { name: 'Bjornstad', touch },
    attachTo: document.body,
    global: { plugins: [createTestI18n({ hud: enHud, common: enCommon })], stubs: { transition: false } },
  });
  mounted.push(wrapper);
  return wrapper;
}

const body = (selector: string) => document.body.querySelector<HTMLElement>(selector);
const bodyAll = (selector: string) => [...document.body.querySelectorAll<HTMLElement>(selector)];

/** A realm's row or an island's tab by its text: the order is alphabetical, so tests don't count positions. */
const rowOf = (name: string) => bodyAll('.realm-line').find((row) => row.querySelector('.realm-name')?.textContent === name || row.querySelector('.realm-sub')?.textContent === name)!;
const tabOf = (name: string) => bodyAll('[data-testid="island-tab"]').find((tab) => tab.textContent!.trim() === name)!;

async function openMenu(wrapper: ReturnType<typeof mountMenu>) {
  await wrapper.find('.menu-trigger').trigger('click');
  await flushPromises();
}

function setPremium(isPremium: boolean) {
  useAuthStore().user = { isPremium } as never;
}

describe('SettlementMenu', () => {
  beforeEach(() => {
    __resetPhoneLayersForTest();
    setActivePinia(createPinia());
    const world = useWorldStore();
    world.worldId = 'w1';
    world.selectedSettlementId = 's1';
    world.hud.level = 3;
    world.model.setIslands([
      { id: 'i1', name: 'Skeld', q: 0, r: 0 },
      { id: 'i2', name: 'Arnes', q: 9, r: 0 },
    ] as never);
    world.myRealms = [summary('s1', 'Bjornstad', 'i1', 3)];
  });
  afterEach(() => {
    mounted.splice(0).forEach((w) => w.unmount());
  });

  describe('trigger', () => {
    it('is one button: the island line over the realm name, no Longhouse level, with menu semantics', async () => {
      const wrapper = mountMenu();
      const trigger = wrapper.find('.menu-trigger');
      expect(trigger.find('.trigger-island').text()).toBe('Skeld ›');
      expect(trigger.find('.trigger-name').text()).toBe('Bjornstad');
      expect(trigger.text()).not.toMatch(/longhouse|lv/i);
      expect(trigger.attributes('aria-haspopup')).toBe('menu');
      expect(trigger.attributes('aria-expanded')).toBe('false');
      await openMenu(wrapper);
      expect(trigger.attributes('aria-expanded')).toBe('true');
      expect(body('[role="menu"]')).not.toBeNull();
    });

    it('closes on Escape and on an outside tap, and stays open on a tap inside', async () => {
      const wrapper = mountMenu();
      await openMenu(wrapper);
      body('.menu')!.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      await flushPromises();
      expect(body('[role="menu"]')).not.toBeNull();
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      await flushPromises();
      expect(body('[role="menu"]')).toBeNull();
      await openMenu(wrapper);
      document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      await flushPromises();
      expect(body('[role="menu"]')).toBeNull();
    });
  });

  describe('standard view (free accounts)', () => {
    it('with one realm opens its row, with Centre and Rename on the same line and no level, lock or hint', async () => {
      const wrapper = mountMenu();
      await openMenu(wrapper);
      const rows = bodyAll('.realm-line');
      expect(rows).toHaveLength(1);
      const row = rows[0]!;
      expect(row.classList.contains('current')).toBe(true);
      expect(row.querySelector('.realm-name')!.textContent).toBe('Skeld');
      expect(row.querySelector('.realm-sub')!.textContent).toBe('Bjornstad');
      expect(row.querySelector('[data-action="centre"]')!.getAttribute('aria-label')).toBe('Centre on map');
      expect(row.querySelector('[data-action="rename"]')!.getAttribute('aria-label')).toBe('Rename…');
      expect(body('[data-testid="realm-detail"]')).toBeNull();
      expect(body('.menu')!.textContent).not.toMatch(/longhouse|premium/i);
    });

    it('shows a single row for an island with one realm and a nested group for an island with several', async () => {
      useWorldStore().myRealms = [
        summary('s1', 'Bjornstad', 'i1', 3),
        summary('s2', 'Nyhavn', 'i1', 2),
        summary('s3', 'Sandspit', 'i2', 1, { isBeachCamp: true }),
      ];
      const wrapper = mountMenu();
      await openMenu(wrapper);
      const groups = bodyAll('[data-testid="island-group"]');
      expect(groups).toHaveLength(1);
      expect(groups[0]!.querySelector('.island-name')!.textContent).toBe('Skeld');
      expect(groups[0]!.querySelector('.island-count')!.textContent).toBe('2 realms');
      expect([...groups[0]!.querySelectorAll('.realm-name')].map((n) => n.textContent)).toEqual(['Bjornstad', 'Nyhavn']);
      // The one-realm island is a row of its own, outside any group: island name over the realm's (beach camp) name.
      const single = bodyAll('.realm-line').find((row) => row.querySelector('.realm-sub'))!;
      expect(groups[0]!.contains(single)).toBe(false);
      expect(single.querySelector('.realm-name')!.textContent).toBe('Arnes');
      expect(single.querySelector('.realm-sub')!.textContent).toBe('Sandspit · Beach camp');
    });

    it('keeps islands and realms in the same order whichever realm is open (switching never moves a row)', async () => {
      useWorldStore().myRealms = [summary('s1', 'Bjornstad', 'i1', 3), summary('s2', 'Nyhavn', 'i2', 2)];
      const order = async () => {
        const wrapper = mountMenu();
        await openMenu(wrapper);
        const names = bodyAll('.realm-line .realm-name').map((n) => n.textContent);
        wrapper.unmount();
        return names;
      };
      useWorldStore().selectedSettlementId = 's1';
      const fromFirst = await order();
      useWorldStore().selectedSettlementId = 's2';
      const fromSecond = await order();
      expect(fromFirst).toEqual(['Arnes', 'Skeld']);
      expect(fromSecond).toEqual(fromFirst);
    });

    it('Centre emits focus-home and closes; Rename emits rename and closes', async () => {
      const wrapper = mountMenu();
      await openMenu(wrapper);
      body('[data-action="centre"]')!.click();
      await flushPromises();
      expect(wrapper.emitted('focus-home')).toHaveLength(1);
      expect(body('[role="menu"]')).toBeNull();

      await openMenu(wrapper);
      body('[data-action="rename"]')!.click();
      await flushPromises();
      expect(wrapper.emitted('rename')).toHaveLength(1);
      expect(body('[role="menu"]')).toBeNull();
    });

    it('every row has Centre and Rename; another realm shows them on hover', async () => {
      useWorldStore().myRealms = [summary('s1', 'Bjornstad', 'i1', 3), summary('s2', 'Nyhavn', 'i2', 2)];
      const wrapper = mountMenu();
      await openMenu(wrapper);
      const rows = bodyAll('.realm-line');
      expect(rows.map((row) => row.querySelectorAll('.icon-btn').length)).toEqual([2, 2]);
      expect(rows.find((row) => !row.classList.contains('current'))!.querySelector('.row-actions')).not.toBeNull();
      expect(body('[data-action="go-to"]')).toBeNull();
    });

    it("Centre on another realm pans there without switching; Rename switches to it first, then asks for the rename", async () => {
      useWorldStore().myRealms = [
        { ...summary('s1', 'Bjornstad', 'i1', 3), q: 1, r: 2 },
        { ...summary('s2', 'Nyhavn', 'i2', 2), q: 7, r: -3 },
      ];
      const world = useWorldStore();
      const switchTo = vi.spyOn(world, 'switchToSettlement').mockResolvedValue();
      const wrapper = mountMenu();
      const other = () => bodyAll('.realm-line').find((row) => !row.classList.contains('current'))!;

      await openMenu(wrapper);
      other().querySelector<HTMLElement>('[data-action="centre"]')!.click();
      await flushPromises();
      expect(wrapper.emitted('focus-realm')).toEqual([[{ q: 7, r: -3 }]]);
      expect(wrapper.emitted('focus-home')).toBeUndefined();
      expect(switchTo).not.toHaveBeenCalled();
      expect(body('[role="menu"]')).toBeNull();

      await openMenu(wrapper);
      other().querySelector<HTMLElement>('[data-action="rename"]')!.click();
      await flushPromises();
      expect(switchTo).toHaveBeenCalledWith('s2');
      // Switched to and centred on, like a row click, then the rename field opens for it.
      expect(wrapper.emitted('focus-home')).toHaveLength(1);
      expect(wrapper.emitted('rename')).toHaveLength(1);
      expect(body('[role="menu"]')).toBeNull();
    });

    it('a click on another realm switches to it, centres on it and closes', async () => {
      useWorldStore().myRealms = [summary('s1', 'Bjornstad', 'i1', 3), summary('s2', 'Nyhavn', 'i2', 2)];
      const switchTo = vi.spyOn(useWorldStore(), 'switchToSettlement').mockResolvedValue();
      const wrapper = mountMenu();
      await openMenu(wrapper);
      bodyAll('.realm-pick').find((b) => b.getAttribute('aria-current') !== 'true')!.click();
      await flushPromises();
      expect(switchTo).toHaveBeenCalledWith('s2');
      expect(wrapper.emitted('focus-home')).toHaveLength(1);
      expect(body('[role="menu"]')).toBeNull();
    });

    it('a click on the current realm only closes', async () => {
      useWorldStore().myRealms = [summary('s1', 'Bjornstad', 'i1', 3), summary('s2', 'Nyhavn', 'i2', 2)];
      const switchTo = vi.spyOn(useWorldStore(), 'switchToSettlement').mockResolvedValue();
      const wrapper = mountMenu();
      await openMenu(wrapper);
      bodyAll('.realm-pick').find((b) => b.getAttribute('aria-current') === 'true')!.click();
      await flushPromises();
      expect(switchTo).not.toHaveBeenCalled();
      expect(wrapper.emitted('focus-home')).toBeUndefined();
      expect(body('[role="menu"]')).toBeNull();
    });

    it('shows no count badge on the trigger', async () => {
      const wrapper = mountMenu();
      expect(wrapper.find('.trigger-badge').exists()).toBe(false);
    });
  });

  describe('extended view (premium accounts)', () => {
    beforeEach(() => {
      setPremium(true);
      const world = useWorldStore();
      world.myRealms = [
        summary('s1', 'Bjornstad', 'i1', 3),
        summary('s1b', 'Skuld', 'i1', 7, { realmId: 's1' }),
        summary('s1c', 'Camp', 'i1', 1, { realmId: 's1', isBeachCamp: true }),
        summary('s2', 'Nyhavn', 'i2', 2),
      ];
      world.hud.queue = [order('building', 'storehouse', 4, 90)];
      world.hud.queueFetchedAt = Date.now();
      world.hud.garrison = [{ unit: 'spear', count: 5 }, { unit: 'bow', count: 2 }];
      world.armies = [{ id: 'a1', atHome: false }, { id: 'a2', atHome: true }] as never;
      world.otherBuildOrders = [{ settlementId: 's2', queue: [] }];
      world.otherBuildOrdersFetchedAt = Date.now();
      world.otherRealms = [{ realmId: 's2', name: 'Nyhavn', garrison: [{ unit: 'spear', count: 9 }], garrisonSpots: [], buildings: [], availableFood: 0, available: { wood: 0, stone: 0, food: 0, iron: 0 } }];
    });

    it("shows the realm's coordinates in the detail", async () => {
      const world = useWorldStore();
      world.myRealms = world.myRealms.map((r) => (r.id === 's1' ? { ...r, q: 12, r: -4 } : r));
      const wrapper = mountMenu();
      await openMenu(wrapper);
      expect(body('[data-testid="realm-coords"]')!.textContent).toContain('(12, -4)');
    });

    it('opens a wider panel with the detail of the open realm: Longhouses highest level first, build, armies, garrison', async () => {
      const wrapper = mountMenu();
      await openMenu(wrapper);
      const detail = body('[data-testid="realm-detail"]')!;
      expect(detail.querySelector('.detail-name')!.textContent).toBe('Bjornstad');
      expect(detail.querySelector('.eyebrow')!.textContent).toBe('Skeld');
      // Longhouses without the beach camp, highest level first.
      expect([...detail.querySelectorAll('.longhouse')].map((l) => [l.querySelector('text')!.textContent, l.querySelector('.lh-name')!.textContent])).toEqual([
        ['7', 'Skuld'],
        ['3', 'Bjornstad'],
      ]);
      const lines = [...detail.querySelectorAll('.line')].map((l) => `${l.querySelector('dt')!.textContent}|${l.querySelector('dd')!.textContent}`);
      expect(lines[0]).toBe('Coordinates|(0, 0)');
      expect(lines[1]).toMatch(/^Building\|.+ → 4 · \d:\d\d$/);
      expect(lines.slice(2)).toEqual(['Armies out|1', 'Garrison|7']);
      expect(detail.querySelector('[data-action="switch"]')).toBeNull();
    });

    it('hovering another realm shows its detail with Switch to; an empty build queue is gold, unknown lines are left out', async () => {
      const world = useWorldStore();
      world.otherRealms = [];
      const wrapper = mountMenu();
      await openMenu(wrapper);
      rowOf('Arnes').dispatchEvent(new Event('mouseenter'));
      await flushPromises();
      const detail = body('[data-testid="realm-detail"]')!;
      expect(detail.querySelector('.detail-name')!.textContent).toBe('Nyhavn');
      expect(detail.querySelector('.line dd.gold')!.textContent).toBe('Build queue empty');
      expect([...detail.querySelectorAll('.line dt')].map((n) => n.textContent)).toEqual(['Coordinates', 'Building']);
      expect(detail.querySelector('[data-action="switch"]')!.textContent!.trim()).toBe('Switch to Nyhavn');
    });

    it("another realm's armies out are its share of the one armies read", async () => {
      const world = useWorldStore();
      world.ownArmies = [
        { id: 'a1', settlementId: 's1', atHome: false },
        { id: 'b1', settlementId: 's2', atHome: false },
        { id: 'b2', settlementId: 's2', atHome: false },
      ] as never;
      world.armiesFetchedAt = Date.now();
      const wrapper = mountMenu();
      await openMenu(wrapper);
      rowOf('Arnes').dispatchEvent(new Event('mouseenter'));
      await flushPromises();
      const detail = body('[data-testid="realm-detail"]')!;
      const lines = [...detail.querySelectorAll('.line')].map((l) => `${l.querySelector('dt')!.textContent}|${l.querySelector('dd')!.textContent}`);
      expect(lines).toContain('Armies out|2');
    });

    it('the detail button switches to the realm', async () => {
      const switchTo = vi.spyOn(useWorldStore(), 'switchToSettlement').mockResolvedValue();
      const wrapper = mountMenu();
      await openMenu(wrapper);
      rowOf('Arnes').dispatchEvent(new Event('mouseenter'));
      await flushPromises();
      body('[data-action="switch"]')!.click();
      await flushPromises();
      expect(switchTo).toHaveBeenCalledWith('s2');
      expect(wrapper.emitted('focus-home')).toHaveLength(1);
    });

    it('marks realms with an empty build queue by a dot, and counts them on the trigger', async () => {
      const wrapper = mountMenu();
      expect(wrapper.find('.trigger-badge').text()).toBe('1');
      await openMenu(wrapper);
      const dotted = bodyAll('.realm-line').filter((row) => row.querySelector('[data-testid="queue-empty-dot"]'));
      expect(dotted).toHaveLength(1);
      expect(dotted[0]!.textContent).toContain('Nyhavn');
    });

    it('free accounts get none of it', async () => {
      setPremium(false);
      const wrapper = mountMenu();
      expect(wrapper.find('.trigger-badge').exists()).toBe(false);
      await openMenu(wrapper);
      expect(body('[data-testid="realm-detail"]')).toBeNull();
      expect(body('[data-testid="queue-empty-dot"]')).toBeNull();
    });
  });

  describe('on a phone (touch)', () => {
    beforeEach(() => {
      Element.prototype.setPointerCapture = () => {};
      useWorldStore().myRealms = [summary('s1', 'Bjornstad', 'i1', 3), summary('s2', 'Nyhavn', 'i2', 2), summary('s3', 'Hrafn', 'i2', 4)];
    });

    it('opens a bottom sheet instead of the dropdown, with the current realm island selected', async () => {
      const wrapper = mountMenu(true);
      expect(wrapper.find('.menu-trigger').attributes('aria-haspopup')).toBe('dialog');
      await openMenu(wrapper);
      expect(body('[role="menu"]')).toBeNull();
      expect(body('[data-testid="realm-picker-sheet"]')).not.toBeNull();
      const tabs = bodyAll('[data-testid="island-tab"]');
      expect(tabs.map((t) => t.textContent!.trim())).toEqual(['Arnes', 'Skeld']);
      expect(tabs.map((t) => t.getAttribute('aria-selected'))).toEqual(['false', 'true']);
      expect(bodyAll('.realm-name').map((n) => n.textContent)).toEqual(['Bjornstad']);
      expect(body('[data-action="centre"]')).not.toBeNull();
    });

    it('the island tabs switch the realms shown; another realm has a Switch cue and a tap switches to it', async () => {
      const switchTo = vi.spyOn(useWorldStore(), 'switchToSettlement').mockResolvedValue();
      const wrapper = mountMenu(true);
      await openMenu(wrapper);
      tabOf('Arnes').click();
      await flushPromises();
      expect(bodyAll('.realm-name').map((n) => n.textContent)).toEqual(['Hrafn', 'Nyhavn']);
      expect(bodyAll('.cue').map((n) => n.textContent)).toEqual(['Switch ›', 'Switch ›']);
      bodyAll('.realm-pick')[1]!.click();
      await flushPromises();
      expect(switchTo).toHaveBeenCalledWith('s2');
      expect(wrapper.emitted('focus-home')).toHaveLength(1);
    });

    it('hides the tab row with a single island', async () => {
      useWorldStore().myRealms = [summary('s1', 'Bjornstad', 'i1', 3), summary('s2', 'Nyhavn', 'i1', 2)];
      const wrapper = mountMenu(true);
      await openMenu(wrapper);
      expect(body('[role="tablist"]')).toBeNull();
      expect(bodyAll('.realm-name')).toHaveLength(2);
    });

    it('Rename closes the sheet, then asks for the rename', async () => {
      const wrapper = mountMenu(true);
      await openMenu(wrapper);
      body('[data-action="rename"]')!.click();
      await flushPromises();
      expect(body('[data-testid="realm-picker-sheet"]')).toBeNull();
      expect(wrapper.emitted('rename')).toHaveLength(1);
    });

    it('premium: realms are cards with Longhouse chips and a status line; an island with one realm shows the full detail', async () => {
      setPremium(true);
      const world = useWorldStore();
      world.myRealms = [
        summary('s1', 'Bjornstad', 'i1', 3),
        summary('s1b', 'Skuld', 'i1', 7, { realmId: 's1' }),
        summary('s2', 'Nyhavn', 'i2', 2),
        summary('s3', 'Hrafn', 'i2', 4),
      ];
      world.hud.queue = [];
      world.hud.garrison = [{ unit: 'spear', count: 5 }];
      const wrapper = mountMenu(true);
      await openMenu(wrapper);
      // Skeld has one realm: the full detail, no tap-to-switch card.
      expect(body('[data-testid="realm-detail"]')).not.toBeNull();
      expect(body('[data-testid="realm-card"]')!.textContent).toContain('Build queue empty');
      expect(body('[data-action="switch"]')).toBeNull();

      tabOf('Arnes').click();
      await flushPromises();
      const cards = bodyAll('[data-testid="realm-card"]');
      expect(cards).toHaveLength(2);
      expect(cards[0]!.tagName).toBe('BUTTON');
      expect(cards[0]!.textContent).toContain('Switch ›');
      expect(body('[data-testid="realm-detail"]')).toBeNull();
    });

    it('premium: the full detail of a lone realm on another island has a Switch to button', async () => {
      setPremium(true);
      const switchTo = vi.spyOn(useWorldStore(), 'switchToSettlement').mockResolvedValue();
      useWorldStore().myRealms = [summary('s1', 'Bjornstad', 'i1', 3), summary('s2', 'Nyhavn', 'i2', 2)];
      const wrapper = mountMenu(true);
      await openMenu(wrapper);
      tabOf('Arnes').click();
      await flushPromises();
      const button = body('[data-action="switch"]')!;
      expect(button.textContent!.trim()).toBe('Switch to Nyhavn');
      button.click();
      await flushPromises();
      expect(switchTo).toHaveBeenCalledWith('s2');
    });
  });
});
