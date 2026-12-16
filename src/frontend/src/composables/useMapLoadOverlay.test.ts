// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { defineComponent, ref } from 'vue';
import { mount } from '@vue/test-utils';
import { useMapLoadOverlay } from './useMapLoadOverlay';
import type { MapLoadState } from '../lib/map/HexMapRenderer';
import { mapLoadStateFraction } from '../lib/map/mapLoadProgress';
import { createTestI18n } from '../test/i18n';
import enHud from '../i18n/locales/en/hud.json';

function setup() {
  const loadStep = ref<string | null>(null);
  const revealing = ref(false);
  const canvasShown = ref(true);
  const loadState = ref<MapLoadState | undefined>({ phase: 'terrain' });
  const mapError = ref<unknown>(null);
  let result!: ReturnType<typeof useMapLoadOverlay>;
  mount(
    defineComponent({
      setup() {
        result = useMapLoadOverlay({ loadStep, revealing, canvasShown, loadState, mapError });
        return () => null;
      },
    }),
    { global: { plugins: [createTestI18n({ hud: enHud })] } },
  );
  return { loadStep, revealing, canvasShown, loadState, mapError, result };
}

describe('useMapLoadOverlay', () => {
  it('orders the steps: load step, then the fog, then the map art', () => {
    const s = setup();
    s.loadStep.value = 'Loading your settlement…';
    s.revealing.value = true;
    expect(s.result.step.value).toBe('Loading your settlement…');
    s.loadStep.value = null;
    expect(s.result.step.value).toBe(enHud.mapStatus.revealingMap);
    s.revealing.value = false;
    expect(s.result.step.value).toBe(enHud.mapLoading.terrain);
  });

  it('has no map art step without a canvas or once the terrain is drawn', () => {
    const s = setup();
    s.canvasShown.value = false;
    expect(s.result.step.value).toBeNull();
    s.canvasShown.value = true;
    s.loadState.value = undefined;
    expect(s.result.step.value).toBeNull();
    s.loadState.value = { phase: 'buildings' };
    expect(s.result.step.value).toBeNull();
    s.loadState.value = { phase: 'ready' };
    expect(s.result.step.value).toBeNull();
  });

  it('has the shared fraction as progress for every step, none without a step', () => {
    const s = setup();
    s.loadState.value = undefined;
    s.loadStep.value = 'Loading your settlement…';
    expect(s.result.progress.value).toBe(0);
    s.loadStep.value = null;
    expect(s.result.progress.value).toBeUndefined();
    const state: MapLoadState = { phase: 'terrain', pages: { loaded: 1, total: 2 } };
    s.loadState.value = state;
    expect(s.result.progress.value).toBe(mapLoadStateFraction(state));
  });

  it('drops the map art step while the canvas mount failed, so only its error card shows', () => {
    const s = setup();
    expect(s.result.step.value).toBe(enHud.mapLoading.terrain);
    s.mapError.value = new Error('atlas fetch failed');
    expect(s.result.step.value).toBeNull();
    expect(s.result.progress.value).toBeUndefined();
  });

  it('shows no bar on a step that still waits once nothing is left to load', () => {
    const s = setup();
    s.loadState.value = { phase: 'ready' };
    s.revealing.value = true;
    expect(s.result.step.value).toBe(enHud.mapStatus.revealingMap);
    expect(s.result.progress.value).toBeUndefined();
  });
});
