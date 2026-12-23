// Which asset pack the game draws its tiles from: the world's schedule (set by an admin), the player's per-device setting
// ("Landscape", Settings → Graphics) and the pack that is in use.
//
// An asset pack is a whole look for the tile art. `default` is the art in `bg_assets_hextile/atlas/`; every other pack is
// a folder next to it (`atlas-snow/`: the same tiles in winter), packed by 3D_assets (README, "Asset packs"). A pack has
// the same frame names, sizes and clips as the default one and holds whole atlas categories: a category it has no pages
// for (the wasted lands, the units) is drawn from the default pack. Not to be confused with atlas.ts' `ATLAS_PACKS`
// (wasted, frozen, peak), which are parts of the world split into categories of their own, inside each asset pack.
//
// Free of Pixi, like atlasManifests.ts, which resolves a category to the active pack's pages.
import { reactive } from 'vue';
import { createChoicePreference } from '../perf/choicePreference';
import { serverNow } from '../time/serverClock';

export const ASSET_PACKS = ['default', 'snow'] as const;
export type AssetPack = (typeof ASSET_PACKS)[number];

/** A world is drawn in `pack` while now is in [`from`, `until`) (ISO instants; null = at once / no end), else in the default pack. */
export interface AssetPackSchedule {
  pack: AssetPack;
  from: string | null;
  until: string | null;
}

/** `world`: as the world's schedule says. `default`: always the usual landscape. */
export const ASSET_PACK_SETTINGS = ['world', 'default'] as const;
export type AssetPackSetting = (typeof ASSET_PACK_SETTINGS)[number];

/** What the player picked. The map follows it through `followAssetPack` (assetPackFollower.ts), started from main.ts. */
export const assetPackPreference = createChoicePreference<AssetPackSetting>('bjarnoy.assetPack', ASSET_PACK_SETTINGS, 'world');

const SCHEDULE_KEY = 'bjarnoy.worldAssetPack';
const NO_SCHEDULE: AssetPackSchedule = { pack: 'default', from: null, until: null };

function readSchedule(): AssetPackSchedule {
  try {
    const stored = JSON.parse(localStorage.getItem(SCHEDULE_KEY) ?? 'null') as Partial<AssetPackSchedule> | null;
    const pack = ASSET_PACKS.find((value) => value === stored?.pack);
    return pack ? { pack, from: stored?.from ?? null, until: stored?.until ?? null } : NO_SCHEDULE;
  } catch {
    // Storage disabled or not JSON.
    return NO_SCHEDULE;
  }
}

const world = reactive({ schedule: readSchedule() });

/** The schedule of the world in play; the default pack when there is none. */
export function worldAssetPack(): AssetPackSchedule {
  return world.schedule;
}

/** Takes over a world's schedule (null: no world) and stores it, so the next page load starts in the right pack. */
export function setWorldAssetPack(schedule: AssetPackSchedule | null): void {
  world.schedule = schedule ? { ...schedule } : NO_SCHEDULE;
  try {
    if (schedule) localStorage.setItem(SCHEDULE_KEY, JSON.stringify(schedule));
    else localStorage.removeItem(SCHEDULE_KEY);
  } catch {
    // Best-effort persistence only.
  }
}

/** The pack to draw at `now` (unix ms). */
export function wantedAssetPack(schedule: AssetPackSchedule, setting: AssetPackSetting, now: number): AssetPack {
  if (setting === 'default') return 'default';
  const started = schedule.from === null || now >= Date.parse(schedule.from);
  const ended = schedule.until !== null && now >= Date.parse(schedule.until);
  return started && !ended ? schedule.pack : 'default';
}

/** The next instant (unix ms) after `now` at which `wantedAssetPack` can answer differently, or null when it never will. */
export function nextAssetPackChange(schedule: AssetPackSchedule, setting: AssetPackSetting, now: number): number | null {
  if (setting === 'default' || schedule.pack === 'default') return null;
  const ahead = [schedule.from, schedule.until]
    .filter((instant) => instant !== null)
    .map((instant) => Date.parse(instant))
    .filter((instant) => instant > now);
  return ahead.length > 0 ? Math.min(...ahead) : null;
}

let active: AssetPack = wantedAssetPack(world.schedule, assetPackPreference.setting, serverNow());

/** The pack every art lookup resolves to: the wanted one at page load, then whatever `switchAssetPack` last switched to. */
export function activeAssetPack(): AssetPack {
  return active;
}

/** Only for atlasManifests.ts' `activateAssetPack`, which swaps the manifests in the same step. */
export function setActiveAssetPack(pack: AssetPack): void {
  active = pack;
}
