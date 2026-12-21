// "Sharp map art" (Settings → Graphics): load the 2x atlas set (`atlas@2x/`, tiles and buildings at twice the resolution) instead
// of the 1x one. Per device like the other graphics settings; off by default, because tile and building art then take roughly 3x
// the GPU memory (measured on a developed demo island: 733 MiB at 1x, about 2.5 GiB at 2x). The set is picked once when the page
// loads (lib/map/atlasSet.ts), so a change applies after a reload.
import { createOnOffPreference } from './onOffPreference';

export const sharpArtPreference = createOnOffPreference('bjarnoy.sharpArt', 'off');
