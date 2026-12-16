// @vitest-environment jsdom
//
// DocsDemoStores gives its subtree stores of its own: what the demo seeds and reads is never the app's, and the app's pinia is
// the active one again once the demo has mounted (code outside components falls back to it).
import { describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import { createPinia, getActivePinia, setActivePinia } from 'pinia';
import { defineComponent, h } from 'vue';
import DocsDemoStores from './DocsDemoStores.vue';
import { useAuthStore } from '../../stores/auth';
import type { UserResponse } from '../../api/types';

describe('DocsDemoStores', () => {
  it('seeds its own stores, leaves the app stores alone and hands the active pinia back', () => {
    const appPinia = createPinia();
    setActivePinia(appPinia);
    useAuthStore(appPinia).user = { permissions: {}, adminWorldIds: {}, isPremium: false } as unknown as UserResponse;

    let seenInChild: boolean | null = null;
    const Child = defineComponent({
      setup() {
        seenInChild = useAuthStore().isPremium;
        return () => h('span', 'child');
      },
    });
    const wrapper = mount(DocsDemoStores, {
      props: { seed: (pinia) => void (useAuthStore(pinia).user = { permissions: {}, adminWorldIds: {}, isPremium: true } as unknown as UserResponse) },
      slots: { default: () => h(Child) },
      global: { plugins: [appPinia] },
    });

    expect(seenInChild).toBe(true); // the child read the demo's store
    expect(useAuthStore(appPinia).isPremium).toBe(false); // the app's is untouched
    expect(getActivePinia()).toBe(appPinia);
    wrapper.unmount();
  });

  it('gives every demo a store set of its own', () => {
    const appPinia = createPinia();
    setActivePinia(appPinia);
    const premium: boolean[] = [];
    const Reader = defineComponent({
      setup() {
        premium.push(useAuthStore().isPremium);
        return () => h('span');
      },
    });
    const seeded = (isPremium: boolean) =>
      mount(DocsDemoStores, {
        props: { seed: (pinia) => void (useAuthStore(pinia).user = { permissions: {}, adminWorldIds: {}, isPremium } as unknown as UserResponse) },
        slots: { default: () => h(Reader) },
        global: { plugins: [appPinia] },
      });
    const a = seeded(false);
    const b = seeded(true);
    expect(premium).toEqual([false, true]);
    a.unmount();
    b.unmount();
  });
});
