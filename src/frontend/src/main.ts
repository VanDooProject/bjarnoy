import { createApp, watch } from 'vue';
import { createPinia } from 'pinia';
import App from './App.vue';
import { DEMO_MODE } from './config';
import { i18n, initLocale } from './i18n';
import { waterDebugFlags, waterDebugTuning, waterPerfStats } from './lib/map/water/waterDebug';
import { fogDebugFlags, fogDebugTuning, fogPerfStats } from './lib/map/HexMapRenderer';
import { installHudMotionAttribute } from './lib/perf/hudMotionAttribute';
import { assetPackPreference } from './lib/map/assetPack';
import { zoomTransitionTuning } from './lib/map/zoomTransition';
import { installChunkErrorHandling, installFocusReload } from './lib/appUpdate';
import { router } from './router';
import { introSignal } from './intro/introSignal';
import { useWorldStore } from './stores/world';
import './style.css';

initLocale();
installChunkErrorHandling(router);
installFocusReload();
installHudMotionAttribute();

const app = createApp(App);
app.use(createPinia());
app.use(router);
app.use(i18n);

app.mount('#app');

// The intro's "Log in" button closes the intro and asks for the login page.
watch(
  () => introSignal.loginRequested,
  (requested) => {
    if (!requested) return;
    introSignal.loginRequested = false;
    void router.push('/login');
  },
  { immediate: true },
);

// Once the map's own art is in, warm the network for the rest of the atlas
// (see atlas.ts). Imported lazily so Pixi stays out of the entry chunk.
void import('./lib/map/atlas').then((atlas) => atlas.startBackgroundAtlasLoad());

// The player picked another landscape in the settings: every tile is drawn from that asset pack from now on. Lazy for the same reason.
watch(
  () => assetPackPreference.setting,
  async (pack) => {
    try {
      const { switchAssetPack } = await import('./lib/map/assetPackSwitch');
      await switchAssetPack(pack);
    } catch (err) {
      console.warn('The asset pack failed to load; the map keeps the art it has', err);
    }
  },
);

// Demo-mode-only debug hooks: let test/screenshot scripts (e.g.
// scripts/screenshot-helpers) drive the app past what the real UI exposes
// yet. Never present in a live (VITE_DEMO_MODE=false) build.
if (DEMO_MODE) {
  // Drives WorldModel mutations directly — e.g. placing a building type the
  // current UI has no picker for (see BuildingModal.vue) — without a real
  // backend or a full building-choice menu.
  (window as unknown as { __demoWorld: () => ReturnType<typeof useWorldStore> }).__demoWorld = () =>
    useWorldStore();
  // Toggles individual fog-rendering mechanisms on/off (HexMapRenderer's
  // FogDebugFlags) so each can be inspected in isolation — see the flags'
  // own doc comments for what each one isolates. Mutate directly, e.g.
  // `window.__fogDebug.distJitter = false`; takes effect on the next
  // rebuild (any camera pan/zoom), it isn't itself a trigger.
  (window as unknown as { __fogDebug: typeof fogDebugFlags }).__fogDebug = fogDebugFlags;
  // Water shader's own debug flags/knobs — the console-side twin of
  // WaterDebugPanel (see waterDebug.ts), exposed on the same terms as
  // __fogDebug above.
  (window as unknown as { __waterDebug: typeof waterDebugFlags }).__waterDebug = waterDebugFlags;
  (window as unknown as { __waterTuning: typeof waterDebugTuning }).__waterTuning = waterDebugTuning;
  // The non-boolean half of the same knob set (currently just the wind-speed
  // multiplier) — see FogDebugTuning.
  (window as unknown as { __fogTuning: typeof fogDebugTuning }).__fogTuning = fogDebugTuning;
  // The read side of the same surface: the counters and phase timings
  // FogPerfPanel renders, exposed so a script can read them too — the panel
  // polls this object, so anything measuring a cull's effect (wave/terrain
  // drawn vs culled) can sample it directly instead of scraping the DOM.
  (window as unknown as { __fogPerf: typeof fogPerfStats }).__fogPerf = fogPerfStats;
  // Same, for the water layer's counters (bake ms/size/count) — WaterPerfPanel
  // polls this object; a script measuring the bake needs the same read.
  (window as unknown as { __waterPerf: typeof waterPerfStats }).__waterPerf = waterPerfStats;
  // Zoom-driven world<->settlement transition's tuning — the console-side
  // twin of ZoomDebugPanel (see zoomTransition.ts), exposed on the same
  // terms as __waterTuning/__fogTuning above.
  (window as unknown as { __zoomTuning: typeof zoomTransitionTuning }).__zoomTuning = zoomTransitionTuning;
}
