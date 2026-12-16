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
 * Wall painting (docs/design/quick-build.md): with the Palisade as the last building and Ctrl or Shift held (`wallPaintReady`), a drag lays a
 * wall line instead of panning. Ctrl+click or Shift+click on the Palisade's bubble in the build ring puts it in hand (`pick`).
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
    /** A click on an own building upgrades it: the mode is on, or Shift is held. */
    applies(): boolean {
      return this.available && (this.on || this.shiftHeld);
    },
    /** The building a click builds on a hex right now: the build mode's, else the last one while Ctrl is held; null when none. */
    quickBuildType(): BuildingType | null {
      if (!this.available) return null;
      if (this.buildMode) return this.buildMode;
      return this.ctrlHeld ? this.lastBuilt : null;
    },
    /** Ctrl or Shift is held with the Palisade as the building in hand: a drag paints a wall line (MapView adds the view and draft conditions). */
    wallPaintReady(): boolean {
      return this.available && (this.ctrlHeld || this.shiftHeld) && this.lastBuilt === 'palisade';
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
    setShift(held: boolean) {
      this.shiftHeld = held;
    },
    setCtrl(held: boolean) {
      this.ctrlHeld = held;
    },
    /** The building `type` is put in hand without ordering it (Ctrl+click on its bubble in the build ring): it is the one built again. */
    pick(type: BuildingType) {
      if (this.available) this.lastBuilt = type;
    },
    /** A building was ordered from the build ring (or by a quick build): it is the one built again. */
    rememberBuilt(type: BuildingType) {
      if (this.available) this.lastBuilt = type;
    },
  },
});
