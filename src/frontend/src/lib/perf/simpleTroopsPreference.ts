// "Simple troops" (Settings → Graphics): armies on the map as today's flag and ship markers instead of their 3D figures and
// the ground shade under them (docs/design/ship-movement.md §4). Per device like the other graphics settings; off by default.
// The map switches at once (useHexMapRenderer watches it), no remount needed.
import { createOnOffPreference } from './onOffPreference';

export const simpleTroopsPreference = createOnOffPreference('bjarnoy.simpleTroops', 'off');
