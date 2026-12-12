// @vitest-environment jsdom
//
// ReportLocationLink.vue: the one link every report card uses for a location. It asks the map to centre on the hex and
// leaves the report window: back to the page it was opened over when that is the map, else to the map.
import { flushPromises, mount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { createRouter, createWebHistory } from 'vue-router';
import ReportLocationLink from './ReportLocationLink.vue';
import { useMapFocus } from '../../composables/useMapFocus';
import { reportsLocation } from '../../lib/modalRoute';
import { createTestI18n } from '../../test/i18n';

const router = createRouter({
  // A web history (jsdom's): only it keeps the `state.back` the close logic reads.
  history: createWebHistory(),
  routes: [
    { path: '/settlement', component: { template: '<div />' } },
    { path: '/docs', component: { template: '<div />' } },
  ],
});

function mountLink(props: { coord: { q: number; r: number }; label?: string; pin?: boolean }) {
  return mount(ReportLocationLink, { props, global: { plugins: [createTestI18n(), router] } });
}

describe('ReportLocationLink', () => {
  it('shows the coordinate unless given a label', () => {
    const plain = mountLink({ coord: { q: 3, r: -1 } });
    expect(plain.get('[data-testid="report-location-link"]').text()).toBe('(3, -1)');
    plain.unmount();
    const labelled = mountLink({ coord: { q: 3, r: -1 }, label: 'Hex 3, -1' });
    expect(labelled.get('[data-testid="report-location-link"]').text()).toBe('Hex 3, -1');
    labelled.unmount();
  });

  it('goes back to the map it was opened over and asks it to centre on the hex', async () => {
    const map = useMapFocus();
    map.clear();
    await router.push('/settlement#world&q=1&r=2&z=0.30');
    await router.push(reportsLocation(router, 'r1'));
    const wrapper = mountLink({ coord: { q: 12, r: -4 } });

    await wrapper.get('[data-testid="report-location-link"]').trigger('click');
    await flushPromises();

    expect(map.pending.value?.coord).toEqual({ q: 12, r: -4 });
    // Back in history to the page the modal was opened over: the link picks no mode or zoom of its own.
    await vi.waitFor(() => expect(router.currentRoute.value.fullPath).toBe('/settlement#world&q=1&r=2&z=0.30'));
    map.clear();
    wrapper.unmount();
  });

  it('a report opened over a page without a map goes to the map instead of leaving the request waiting', async () => {
    const map = useMapFocus();
    map.clear();
    await router.push('/docs');
    await router.push(reportsLocation(router, 'r1'));
    const wrapper = mountLink({ coord: { q: 12, r: -4 } });

    await wrapper.get('[data-testid="report-location-link"]').trigger('click');
    await flushPromises();

    expect(router.currentRoute.value.path).toBe('/settlement');
    expect(map.pending.value?.coord).toEqual({ q: 12, r: -4 });
    map.clear();
    wrapper.unmount();
  });

  it('outside a report window (the HUD panel on the map) only asks the map to centre and emits navigate', async () => {
    const map = useMapFocus();
    map.clear();
    await router.push('/settlement');
    const wrapper = mountLink({ coord: { q: 5, r: 6 }, pin: true });
    expect(wrapper.find('svg.pin').exists()).toBe(true);

    await wrapper.get('[data-testid="report-location-link"]').trigger('click');
    await flushPromises();

    expect(router.currentRoute.value.path).toBe('/settlement');
    expect(map.pending.value?.coord).toEqual({ q: 5, r: 6 });
    expect(wrapper.emitted('navigate')).toHaveLength(1);
    map.clear();
    wrapper.unmount();
  });
});
