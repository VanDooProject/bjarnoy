// What an own army standing on its hex can found there: "Settle here" (or "Land here" on a shoreline hex) and "Set up camp". One place for
// the army ring, the army detail (phone drawer, desktop panel) and the tile ring's lock hint; eligibility is `foundingSources.ts`, the
// action is the store's `startFoundingAt`, the same path the tile ring's bubbles take.
import { useI18n } from 'vue-i18n';
import { useWorldStore } from '../stores/world';
import { useUnitCatalogueStore } from '../stores/unitCatalogue';
import { DEMO_MODE } from '../config';
import { foundingLock, foundingOfferAt, isCampSite, MINIMUM_SPACING, type FoundingLock, type FoundingOfferKind } from '../lib/founding';
import { armyStandingHex, foundingArmiesStandingAt, settlersForFoundingLock, type FoundingMission } from '../lib/units/foundingSources';
import type { AxialCoord } from '../lib/hex/coords';
import type { MessageSchema } from '../i18n/schema';

export interface ArmyFoundingOffer {
  id: 'found' | 'setupcamp';
  mission: FoundingMission;
  label: string;
  /** Locked (the founding renown lock); the hint says why. */
  disabled: boolean;
  hint?: string;
  /** The hex the army stands on, the target of the mission. */
  coord: AxialCoord;
}

export function useArmyFoundingOffers() {
  const world = useWorldStore();
  const catalogue = useUnitCatalogueStore();
  const { t } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });

  function foundingLockHint(lock: FoundingLock): string {
    switch (lock.reason) {
      case 'settlers':
        return t('hud.ringMenu.actions.foundNeedsSettlers', { have: lock.have, need: lock.need });
      case 'renown':
        return t('hud.ringMenu.actions.foundNeedsRenown', { total: Math.floor(lock.total), required: Math.round(lock.required) });
      case 'renownUnknown':
        return t('hud.ringMenu.actions.foundRenownUnknown');
    }
  }

  /**
   * The founding bubble a hex gets, for the tile ring and the army ring alike (the one decision lives in `foundingOfferAt`):
   * `null` where founding is never possible, otherwise its label, and disabled with a hint when the hex is too close to a realm
   * (checked first, it is about the hex) or the settlers / renown lock holds. `settlesHere`: an own army stands on the hex.
   */
  function foundingBubbleAt(
    coord: AxialCoord,
    settlesHere: boolean,
  ): { id: FoundingOfferKind; label: string; disabled: boolean; hint?: string } | null {
    const offer = foundingOfferAt(
      coord,
      world.model.terrainOf,
      (c) => world.model.getRiverTile(c.q, c.r),
      (c) => world.model.giantAnchorAt(c),
      world.model.allClaimDiscs(),
      settlesHere,
    );
    if (!offer) return null;
    // Any realm's garrison or own army out in the field with a full convoy unlocks it, not only the open realm's.
    const lock = foundingLock(settlersForFoundingLock(world.sendRealms, catalogue.byType), world.hud.renown);
    const label = t(
      offer.kind === 'land-here'
        ? 'hud.ringMenu.actions.landHere'
        : offer.kind === 'settle-here'
          ? 'hud.ringMenu.actions.settleHere'
          : 'hud.ringMenu.actions.sendSettlers',
    );
    if (offer.tooClose) {
      return { id: offer.kind, label, disabled: true, hint: t('hud.ringMenu.actions.foundTooClose', { hexes: MINIMUM_SPACING }) };
    }
    return { id: offer.kind, label, disabled: lock !== null, hint: lock ? foundingLockHint(lock) : undefined };
  }

  /** The founding offers of one own army; empty unless it stands (not marching) on a hex where it can found or set up a camp. */
  function offersFor(armyId: string): ArmyFoundingOffer[] {
    void world.hud.tick; // an army that arrives stops being mid-march: the offer appears with the next tick
    const army = world.armies.find((a) => a.id === armyId);
    if (!army) return [];
    const coord = armyStandingHex(army);
    const standsHere = (mission: FoundingMission) =>
      foundingArmiesStandingAt(mission, world.sendRealms, coord, Date.now()).some((a) => a.id === armyId);
    const tile = world.model.getTile(coord.q, coord.r);
    const riverAt = (c: { q: number; r: number }) => world.model.getRiverTile(c.q, c.r);
    const offers: ArmyFoundingOffer[] = [];
    // A realm is founded on unclaimed land only, as the tile ring offers it.
    if (tile && !tile.ownerId && standsHere('found')) {
      const bubble = foundingBubbleAt(coord, true);
      if (bubble) {
        offers.push({ id: 'found', mission: 'found', label: bubble.label, disabled: bubble.disabled, hint: bubble.hint, coord });
      }
    }
    if (tile && !DEMO_MODE && isCampSite(tile, world.model.terrainOf, (c) => world.model.giantAnchorAt(c), riverAt) && standsHere('setupcamp')) {
      offers.push({ id: 'setupcamp', mission: 'setupcamp', label: t('hud.ringMenu.actions.setUpCamp'), disabled: false, coord });
    }
    return offers;
  }

  /** Starts the mission at the army's hex: the store opens the send picker with this army preselected. */
  function startOffer(offer: ArmyFoundingOffer) {
    world.startFoundingAt(offer.coord, offer.mission);
  }

  return { offersFor, startOffer, foundingLockHint, foundingBubbleAt };
}
