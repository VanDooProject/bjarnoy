import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it } from 'vitest';
import { useAuthStore } from './auth';
import { useQuickUpgradeStore } from './quickUpgrade';

function account(isPremium: boolean) {
  useAuthStore().user = { id: 'u1', userName: 'p', permissions: {}, adminWorldIds: {}, preferredLocale: null, isPremium } as never;
}

describe('quickUpgrade store', () => {
  beforeEach(() => setActivePinia(createPinia()));

  it('a premium account: the mode and Shift both make it apply, only the mode is "active"', () => {
    account(true);
    const quick = useQuickUpgradeStore();
    expect(quick.applies).toBe(false);
    quick.setShift(true);
    expect(quick.applies).toBe(true);
    expect(quick.active).toBe(false);
    quick.setShift(false);
    quick.start();
    expect(quick.active).toBe(true);
    expect(quick.applies).toBe(true);
    quick.stop();
    expect(quick.on).toBe(false);
    expect(quick.applies).toBe(false);
  });

  it('a free account: start does nothing and a held Shift never applies', () => {
    account(false);
    const quick = useQuickUpgradeStore();
    quick.start();
    expect(quick.on).toBe(false);
    quick.setShift(true);
    expect(quick.available).toBe(false);
    expect(quick.applies).toBe(false);
    expect(quick.active).toBe(false);
  });

  it('an account that loses premium while the mode is on no longer has it active', () => {
    account(true);
    const quick = useQuickUpgradeStore();
    quick.start();
    useAuthStore().user = { ...useAuthStore().user!, isPremium: false };
    expect(quick.active).toBe(false);
    expect(quick.applies).toBe(false);
  });

  describe('quick build', () => {
    it('the build mode and the quick upgrade mode exclude each other', () => {
      account(true);
      const quick = useQuickUpgradeStore();
      quick.start();
      quick.startBuild('barracks');
      expect(quick.on).toBe(false);
      expect(quick.buildActive).toBe(true);
      expect(quick.active).toBe(false);
      expect(quick.modeActive).toBe(true);
      quick.start();
      expect(quick.buildMode).toBeNull();
      expect(quick.active).toBe(true);
      quick.stop();
      expect(quick.modeActive).toBe(false);
      quick.startBuild('tower');
      quick.stop();
      expect(quick.buildMode).toBeNull();
      expect(quick.modeActive).toBe(false);
    });

    it('starting the build mode makes its building the last one', () => {
      account(true);
      const quick = useQuickUpgradeStore();
      quick.rememberBuilt('farm');
      quick.startBuild('barracks');
      expect(quick.lastBuilt).toBe('barracks');
      quick.stop();
      expect(quick.lastBuilt).toBe('barracks');
    });

    it('quickBuildType: the mode wins, else the last building while Ctrl is held, else none', () => {
      account(true);
      const quick = useQuickUpgradeStore();
      expect(quick.quickBuildType).toBeNull();
      quick.setCtrl(true);
      expect(quick.quickBuildType).toBeNull();
      quick.rememberBuilt('farm');
      expect(quick.quickBuildType).toBe('farm');
      quick.setCtrl(false);
      expect(quick.quickBuildType).toBeNull();
      quick.startBuild('barracks');
      expect(quick.quickBuildType).toBe('barracks');
    });

    it('a free account gets nothing: no last building, no mode, no quick build', () => {
      account(false);
      const quick = useQuickUpgradeStore();
      quick.rememberBuilt('farm');
      quick.startBuild('barracks');
      quick.setCtrl(true);
      expect(quick.lastBuilt).toBeNull();
      expect(quick.buildMode).toBeNull();
      expect(quick.buildActive).toBe(false);
      expect(quick.quickBuildType).toBeNull();
    });
  });

  describe('wall painting', () => {
    it('is ready with the Palisade in hand and Ctrl held, not for any other building or without Ctrl', () => {
      account(true);
      const quick = useQuickUpgradeStore();
      quick.rememberBuilt('palisade');
      expect(quick.wallPaintReady).toBe(false);
      quick.setCtrl(true);
      expect(quick.wallPaintReady).toBe(true);
      quick.rememberBuilt('tower');
      expect(quick.wallPaintReady).toBe(false);
    });

    it('Shift alone never arms it, even with the Palisade in hand', () => {
      account(true);
      const quick = useQuickUpgradeStore();
      quick.rememberBuilt('palisade');
      quick.setShift(true);
      expect(quick.wallPaintReady).toBe(false);
      expect(quick.quickBuildType).toBeNull();
      expect(quick.applies).toBe(true);
    });

    it('after a Shift+click pick Shift works like Ctrl until it is let go', () => {
      account(true);
      const quick = useQuickUpgradeStore();
      quick.setShift(true);
      quick.pick('palisade', true);
      expect(quick.wallPaintReady).toBe(true);
      expect(quick.quickBuildType).toBe('palisade');
      // Shift carries the pick, not the quick upgrade.
      expect(quick.applies).toBe(false);
      expect(quick.shiftUpgrades).toBe(false);
      quick.setShift(false);
      quick.setShift(true);
      expect(quick.wallPaintReady).toBe(false);
      expect(quick.quickBuildType).toBeNull();
      expect(quick.applies).toBe(true);
    });

    it('the Shift pick is for wall painting only: another building in hand gives Shift its own meaning back', () => {
      account(true);
      const quick = useQuickUpgradeStore();
      quick.setShift(true);
      quick.pick('palisade', true);
      expect(quick.quickBuildType).toBe('palisade');
      quick.rememberBuilt('farm');
      expect(quick.quickBuildType).toBeNull();
      expect(quick.applies).toBe(true);
    });

    it('a Ctrl+click pick leaves Shift its own meaning', () => {
      account(true);
      const quick = useQuickUpgradeStore();
      quick.setShift(true);
      quick.pick('palisade', false);
      expect(quick.wallPaintReady).toBe(false);
      expect(quick.applies).toBe(true);
    });

    it('picking the Palisade puts it in hand', () => {
      account(true);
      const quick = useQuickUpgradeStore();
      quick.pick('palisade');
      quick.setCtrl(true);
      expect(quick.lastBuilt).toBe('palisade');
      expect(quick.wallPaintReady).toBe(true);
    });

    it('picking the Palisade ends a running mode, so the drag can lay the wall', () => {
      account(true);
      const quick = useQuickUpgradeStore();
      quick.start();
      quick.pick('palisade');
      expect(quick.modeActive).toBe(false);
      quick.startBuild('barracks');
      quick.pick('palisade');
      expect(quick.modeActive).toBe(false);
      expect(quick.lastBuilt).toBe('palisade');
    });

    it('a free account never has it: nothing is picked and it is never ready', () => {
      account(false);
      const quick = useQuickUpgradeStore();
      quick.pick('palisade');
      quick.setCtrl(true);
      expect(quick.lastBuilt).toBeNull();
      expect(quick.wallPaintReady).toBe(false);
    });
  });
});
