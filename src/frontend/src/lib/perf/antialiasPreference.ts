// The map canvas's antialiasing (MSAA) as a per-device graphics setting,
// persisted next to the animation setting (animationPreference.ts) and for
// the same reason: it is a property of this device, not of the account.
//
// MSAA smooths the edges of drawn geometry (borders, the hover outline, the
// range overlay, construction dials); tile and building art are sprites whose
// edges come from their textures and look the same either way. What it costs
// is fill: every blended pixel is written once per sample. On a GPU that is
// noise, but on a weak or software renderer it is a large share of the frame -
// measured on a software-rendered 1280x720 settlement view, turning it off
// took the frame without water and fog from 4.6 to 7.3 fps (issue #416).
//
// WebGL fixes antialiasing when the context is created, so a change applies
// the next time the map is mounted, not to the canvas already on screen.
import { createOnOffPreference, type OnOffSetting } from './onOffPreference';

export type AntialiasSetting = OnOffSetting;

/** `enabled` is what HexMapRenderer.mount passes to Pixi's `antialias`. */
export const antialiasPreference = createOnOffPreference('bjarnoy.antialias', 'on');
