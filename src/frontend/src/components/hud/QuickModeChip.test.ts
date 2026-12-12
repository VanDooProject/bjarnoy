// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import QuickModeChip from './QuickModeChip.vue';
import { createTestI18n } from '../../test/i18n';
import enHud from '../../i18n/locales/en/hud.json';

const mountChip = (props: { mode: 'upgrade' | 'build' | null; building?: string }) =>
  mount(QuickModeChip, { props, global: { plugins: [createTestI18n({ hud: enHud })], stubs: { transition: false } } });

describe('QuickModeChip', () => {
  it('says Quick upgrade for the upgrade mode', () => {
    const chip = mountChip({ mode: 'upgrade' });
    expect(chip.get('[data-testid="quick-mode-title"]').text()).toBe('Quick upgrade');
    expect(chip.get('[data-testid="quick-mode-stop"]').attributes('aria-label')).toBe('Stop quick upgrade');
  });

  it('names the building in the build mode and stops with the same button', async () => {
    const chip = mountChip({ mode: 'build', building: 'Farm' });
    expect(chip.get('[data-testid="quick-mode-title"]').text()).toBe('Build mode: Farm');
    expect(chip.get('[data-testid="quick-mode-stop"]').attributes('aria-label')).toBe('Stop build mode');
    await chip.get('[data-testid="quick-mode-stop"]').trigger('click');
    expect(chip.emitted('stop')).toHaveLength(1);
  });

  it('shows no chip without a mode', () => {
    expect(mountChip({ mode: null }).find('[data-testid="quick-mode-chip"]').exists()).toBe(false);
  });
});
