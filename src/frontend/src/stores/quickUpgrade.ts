import { defineStore } from 'pinia';
import type { Tile } from '../lib/map/types';
import { useAuthStore } from './auth';

/** A building type id as the build ring orders it (`Tile['buildingType']`). */
type BuildingType = NonNullable<Tile['buildingType']>;

/**
 * The premium quick inputs, one store so every way in and out is shared. Free accounts get none of it: `available` is false for
 * them, so nothing here ever applies. See MapView.vue for what happens on a click and composables/useQuickUpgradeInput.ts for how
 * the modes are turned off again.
 *
 * Quick upgrade: a click or tap on one of the player's own upgradable buildings orders its next level at once, without the ring
 * menu. Two ways in, one rule: the quick upgrade MODE (`on`, turned on by holding the Upgrade bubble; every tap on an own building
 * then upgrades it) and a held Shift key (`shiftHeld`, desktop, no mode).
 *
 * Quick build (docs/design/quick-build.md): the building last ordered from the build ring (`lastBuilt`, in memory only, account
 * wide), a held Ctrl key (Cmd on a Mac, `ctrlHeld`) that makes a click build it, and the build MODE (`buildMode`, turned on by
 * holding a building's bubble; every tap on a hex then builds that building). Shift also opens the ring on its build layer.
 *
 * Wall painting (docs/design/quick-build.md): with the Palisade as the last building and Ctrl held (`wallPaintReady`), a drag lays a
 * wall line instead of panning. Ctrl+click or Shift+click on the Palisade's bubble in the build ring puts it in hand (`pick`). After a
 * Shift+click pick (`shiftPick`), Shift works like Ctrl until it is let go (`ctrlLike`); without one, Shift keeps its own meaning.
 *
 * Only one mode runs at a time: starting one stops the other.
 */
export const useQuickUpgradeStore = defineStore('quickUpgrade', {
  state: () => ({
    /** The quick upgrade mode: turned on by `start`, off by `stop`. */
    on: false,
    /** Shift is held right now. */
    shiftHeld: false,
    /** Ctrl (Cmd on a Mac) is held right now. */
    ctrlHeld: false,
    /** The building in hand was picked with Shift+click in the build ring and Shift has not been let go since: Shift works like Ctrl. */
    shiftPick: false,
    /** The build mode's building, or null while the mode is off. */
    buildMode: null as BuildingType | null,
    /** The building type last ordered from the build ring (or by a quick build); null until one was. */
    lastBuilt: null as BuildingType | null,
  }),
  getters: {
    /** The account may use the quick inputs at all (premium). */
    available: () => useAuthStore().isPremium,
    /** The quick upgrade mode is on (and the account may use it). */
    active(): boolean {
      return this.on && this.available;
    },
    /** The build mode is on (and the account may use it). */
    buildActive(): boolean {
      return this.buildMode !== null && this.available;
    },
    /** Either mode is on: the status chip shows, the map's long press and every other exit apply. */
    modeActive(): boolean {
      return this.active || this.buildActive;
    },
    /** Shift is held with its own meaning (quick upgrade, ring on Build): not while it carries a Shift+click pick. */
    shiftUpgrades(): boolean {
      return this.shiftHeld && !this.shiftPaints;
    },
    /** Shift is held and carries a Shift+click pick of the Palisade (wall painting only: another building in hand ends it). */
    shiftPaints(): boolean {
      return this.shiftHeld && this.shiftPick && this.lastBuilt === 'palisade';
    },
    /** Ctrl is held, or Shift while it carries a Shift+click pick of the Palisade: the quick build and the wall painting apply. */
    ctrlLike(): boolean {
      return this.ctrlHeld || this.shiftPaints;
    },
    /** A click on an own building upgrades it: the mode is on, or Shift is held (with its own meaning). */
    applies(): boolean {
      return this.available && (this.on || this.shiftUpgrades);
    },
    /** The building a click builds on a hex right now: the build mode's, else the last one while Ctrl (`ctrlLike`) is held; null when none. */
    quickBuildType(): BuildingType | null {
      if (!this.available) return null;
      if (this.buildMode) return this.buildMode;
      return this.ctrlLike ? this.lastBuilt : null;
    },
    /** Ctrl (`ctrlLike`) is held with the Palisade as the building in hand: a drag paints a wall line (MapView adds the view and draft conditions). */
    wallPaintReady(): boolean {
      return this.available && this.ctrlLike && this.lastBuilt === 'palisade';
    },
  },
  actions: {
    /** Turns the quick upgrade mode on (and the build mode off); nothing for an account without premium. */
    start() {
      if (!this.available) return;
      this.buildMode = null;
      this.on = true;
    },
    /** Turns the build mode on with `type` (and the quick upgrade mode off); it becomes the last building. */
    startBuild(type: BuildingType) {
      if (!this.available) return;
      this.on = false;
      this.buildMode = type;
      this.lastBuilt = type;
    },
    /** Turns whichever mode is on off. */
    stop() {
      this.on = false;
      this.buildMode = null;
    },
    /** Letting Shift go ends a Shift+click pick's hold on it. */
    setShift(held: boolean) {
      this.shiftHeld = held;
      if (!held) this.shiftPick = false;
    },
    setCtrl(held: boolean) {
      this.ctrlHeld = held;
    },
    /**
     * The building `type` is put in hand without ordering it (Ctrl+click or Shift+click on its bubble in the build ring): it is the one
     * built again. A running mode ends: the drag that lays the wall needs the map's plain press. `viaShift`: picked with Shift (and not Ctrl), so Shift works like Ctrl until it is let go.
     */
    pick(type: BuildingType, viaShift = false) {
      if (!this.available) return;
      this.stop();
      this.lastBuilt = type;
      this.shiftPick = viaShift && this.shiftHeld;
    },
    /** A building was ordered from the build ring (or by a quick build): it is the one built again. */
    rememberBuilt(type: BuildingType) {
      if (this.available) this.lastBuilt = type;
    },
  },
});
