// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { nextAssetPackChange, wantedAssetPack, type AssetPackSchedule } from './assetPack';

const FROM = '2026-12-01T00:00:00Z';
const UNTIL = '2027-01-07T00:00:00Z';
const at = (iso: string) => Date.parse(iso);

function snow(from: string | null = FROM, until: string | null = UNTIL): AssetPackSchedule {
  return { pack: 'snow', from, until };
}

describe('wantedAssetPack', () => {
  it('draws the scheduled pack from its start up to, not including, its end', () => {
    expect(wantedAssetPack(snow(), 'world', at(FROM) - 1)).toBe('default');
    expect(wantedAssetPack(snow(), 'world', at(FROM))).toBe('snow');
    expect(wantedAssetPack(snow(), 'world', at(UNTIL) - 1)).toBe('snow');
    expect(wantedAssetPack(snow(), 'world', at(UNTIL))).toBe('default');
  });

  it('starts at once without a start and never ends without an end', () => {
    expect(wantedAssetPack(snow(null, UNTIL), 'world', 0)).toBe('snow');
    expect(wantedAssetPack(snow(FROM, null), 'world', at('2099-01-01T00:00:00Z'))).toBe('snow');
    expect(wantedAssetPack(snow(null, null), 'world', 0)).toBe('snow');
  });

  it('draws the default pack for a player who picked Standard', () => {
    expect(wantedAssetPack(snow(), 'default', at(FROM))).toBe('default');
  });
});

describe('nextAssetPackChange', () => {
  it('is the start, then the end, then nothing', () => {
    expect(nextAssetPackChange(snow(), 'world', at(FROM) - 1)).toBe(at(FROM));
    expect(nextAssetPackChange(snow(), 'world', at(FROM))).toBe(at(UNTIL));
    expect(nextAssetPackChange(snow(), 'world', at(UNTIL))).toBeNull();
  });

  it('is nothing when the answer never changes: no dates, the default pack, or a player on Standard', () => {
    expect(nextAssetPackChange(snow(null, null), 'world', 0)).toBeNull();
    expect(nextAssetPackChange({ pack: 'default', from: FROM, until: UNTIL }, 'world', 0)).toBeNull();
    expect(nextAssetPackChange(snow(), 'default', 0)).toBeNull();
  });
});

describe('the active pack at page load', () => {
  afterEach(() => {
    localStorage.clear();
    vi.resetModules();
  });

  const load = () => {
    vi.resetModules();
    return import('./assetPack');
  };

  it('is the default without a stored world, or with a stored pack that does not exist', async () => {
    expect((await load()).activeAssetPack()).toBe('default');
    localStorage.setItem('bjarnoy.worldAssetPack', '{"pack":"lava"}');
    expect((await load()).activeAssetPack()).toBe('default');
    localStorage.setItem('bjarnoy.worldAssetPack', 'not json');
    expect((await load()).activeAssetPack()).toBe('default');
  });

  it('follows the stored schedule of the last world, unless the player picked Standard', async () => {
    (await load()).setWorldAssetPack(snow(null, null));
    expect((await load()).activeAssetPack()).toBe('snow');
    localStorage.setItem('bjarnoy.assetPack', 'default');
    expect((await load()).activeAssetPack()).toBe('default');
  });

  it('forgets the stored schedule when there is no world', async () => {
    const { setWorldAssetPack } = await load();
    setWorldAssetPack(snow(null, null));
    setWorldAssetPack(null);
    expect(localStorage.getItem('bjarnoy.worldAssetPack')).toBeNull();
    expect((await load()).worldAssetPack().pack).toBe('default');
  });

  it('keeps drawing the pack in use until the switch: a new schedule alone changes nothing', async () => {
    const { activeAssetPack, setWorldAssetPack } = await load();
    setWorldAssetPack(snow(null, null));
    expect(activeAssetPack()).toBe('default');
  });
});
