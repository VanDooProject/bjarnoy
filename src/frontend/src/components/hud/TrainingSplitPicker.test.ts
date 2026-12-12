// @vitest-environment jsdom
//
// The training split control: "Fastest" is shown locked (disabled, with the Premium note) while it is locked, and picking a
// choice updates the v-models.
import { describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import TrainingSplitPicker from './TrainingSplitPicker.vue';
import { createTestI18n } from '../../test/i18n';
import enHud from '../../i18n/locales/en/hud.json';

function mountPicker(props: { mode: 'here' | 'distribute'; split: 'evenly' | 'fastest'; fastestLocked: boolean }) {
  return mount(TrainingSplitPicker, {
    props: { distributeCount: 3, ...props },
    global: { plugins: [createTestI18n({ hud: enHud })] },
  });
}

describe('TrainingSplitPicker', () => {
  it('shows only the "Train in" choice while the order stays in this building', () => {
    const wrapper = mountPicker({ mode: 'here', split: 'evenly', fastestLocked: true });
    expect(wrapper.findAll('[role="group"]')).toHaveLength(1);
    expect(wrapper.find('.premium-note').exists()).toBe(false);
  });

  it('locks Fastest and explains why when it is locked', async () => {
    const wrapper = mountPicker({ mode: 'distribute', split: 'evenly', fastestLocked: true });
    const fastest = wrapper.get('button.fastest');
    expect(fastest.attributes('disabled')).toBeDefined();
    expect(fastest.text()).toContain('🔒');
    expect(wrapper.get('.premium-note').text()).toContain('Premium');
    await fastest.trigger('click');
    expect(wrapper.emitted('update:split')).toBeUndefined();
  });

  it('lets Fastest be picked when it is not locked', async () => {
    const wrapper = mountPicker({ mode: 'distribute', split: 'evenly', fastestLocked: false });
    const fastest = wrapper.get('button.fastest');
    expect(fastest.attributes('disabled')).toBeUndefined();
    expect(wrapper.find('.premium-note').exists()).toBe(false);
    await fastest.trigger('click');
    expect(wrapper.emitted('update:split')?.[0]).toEqual(['fastest']);
  });
});
