// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import WallPaintConfirm from './WallPaintConfirm.vue';
import { createTestI18n } from '../../test/i18n';
import enHud from '../../i18n/locales/en/hud.json';

function card(props: Record<string, unknown> = {}) {
  return mount(WallPaintConfirm, {
    props: { renderer: null, request: { coord: { q: 1, r: 2 }, count: 3, cost: { wood: 30, stone: 15 } }, ...props },
    global: { plugins: [createTestI18n({ hud: enHud })], stubs: { transition: false } },
  });
}

describe('WallPaintConfirm', () => {
  afterEach(() => vi.restoreAllMocks());

  it('names the number of wall hexes and shows the whole cost', () => {
    const wrapper = card();
    expect(wrapper.get('[data-testid="wall-paint-title"]').text()).toBe('Build 3 wall hexes');
    const text = wrapper.get('[data-testid="wall-paint-confirm"]').text();
    expect(text).toContain('30');
    expect(text).toContain('15');
    wrapper.unmount();
  });

  it('uses the singular for one hex', () => {
    const wrapper = card({ request: { coord: { q: 1, r: 2 }, count: 1, cost: { wood: 10 } } });
    expect(wrapper.get('[data-testid="wall-paint-title"]').text()).toBe('Build 1 wall hex');
    wrapper.unmount();
  });

  it('Confirm and Cancel each emit their own answer', async () => {
    const wrapper = card();
    await wrapper.get('[data-testid="wall-paint-confirm-button"]').trigger('click');
    expect(wrapper.emitted('confirm')).toHaveLength(1);
    expect(wrapper.emitted('cancel')).toBeUndefined();
    await wrapper.get('[data-testid="wall-paint-cancel-button"]').trigger('click');
    expect(wrapper.emitted('cancel')).toHaveLength(1);
    wrapper.unmount();
  });

  it('shows nothing without a request', () => {
    const wrapper = card({ request: null });
    expect(wrapper.find('[data-testid="wall-paint-confirm"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it('pins itself under the last hex, following the renderer', async () => {
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      queueMicrotask(() => cb(0));
      return 1;
    });
    const hexCenterScreen = vi.fn(() => ({ x: 320, y: 210 }));
    const wrapper = card({ renderer: { hexCenterScreen } });
    await Promise.resolve();
    await Promise.resolve();
    expect(hexCenterScreen).toHaveBeenCalledWith({ q: 1, r: 2 });
    const el = wrapper.get('.wall-confirm').element as HTMLElement;
    expect(el.style.getPropertyValue('--anchor-x')).toBe('320px');
    expect(el.style.getPropertyValue('--anchor-y')).toBe('210px');
    wrapper.unmount();
  });
});
