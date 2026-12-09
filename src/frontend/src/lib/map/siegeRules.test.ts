import { describe, expect, it } from 'vitest';
import { isAttackableSettlement, isHostileWallTile, siegeAttackOptions } from './siegeRules';

const wall = { buildingType: 'palisade', buildingLevel: 2, ownerId: 's-enemy' };
const none = new Set<string>();

describe('isHostileWallTile', () => {
  it('is true for a standing palisade or gate of another player', () => {
    expect(isHostileWallTile(wall, 'enemy', 'me', none)).toBe(true);
    expect(isHostileWallTile({ ...wall, buildingType: 'palisadegate' }, 'enemy', 'me', none)).toBe(true);
  });

  it('is false for the player\'s own wall', () => {
    expect(isHostileWallTile(wall, 'me', 'me', none)).toBe(false);
  });

  it('is false for a friend\'s wall (same guild or a guild at peace)', () => {
    expect(isHostileWallTile(wall, 'enemy', 'me', new Set(['enemy']))).toBe(false);
  });

  it('is false for every other building and for a wall that is only a foundation', () => {
    expect(isHostileWallTile({ ...wall, buildingType: 'tower' }, 'enemy', 'me', none)).toBe(false);
    expect(isHostileWallTile({ ...wall, buildingLevel: 0 }, 'enemy', 'me', none)).toBe(false);
    expect(isHostileWallTile({ ...wall, buildingLevel: undefined }, 'enemy', 'me', none)).toBe(false);
  });

  it('is true for a rival anonymous settlement\'s wall (no account, so nobody\'s friend)', () => {
    expect(isHostileWallTile(wall, null, 'me', new Set(['enemy']))).toBe(true);
  });

  it('compares the wall owner\'s user id (not a settlement id) with the guild friends', () => {
    // The friend's wall sits on tile.ownerId 's-friend' (a settlement id); only the account id 'friend' is in the guild set.
    const friendsWall = { ...wall, ownerId: 's-friend' };
    expect(isHostileWallTile(friendsWall, 'friend', 'me', new Set(['friend']))).toBe(false);
    expect(isHostileWallTile(friendsWall, 'friend', 'me', none)).toBe(true);
  });

  it('is false without a known owner', () => {
    expect(isHostileWallTile({ ...wall, ownerId: undefined }, 'enemy', 'me', none)).toBe(false);
    expect(isHostileWallTile(wall, undefined, 'me', none)).toBe(false);
  });
});

describe('siegeAttackOptions', () => {
  it('opens an Attack on the wall owner with the wall hex as the preferred target building', () => {
    expect(siegeAttackOptions(wall, { q: 4, r: -2 })).toEqual({
      mission: 'attack',
      targetSettlementId: 's-enemy',
      targetBuildingCoord: { q: 4, r: -2 },
    });
  });

  it('has nothing to attack on a hex without a settlement', () => {
    expect(siegeAttackOptions({}, { q: 4, r: -2 })).toBeNull();
  });
});

describe('isAttackableSettlement', () => {
  // Regression: the ring offered Attack on every settlement that was not one of the open player's realms, so a guildmate's or a
  // peace partner's hex offered it and the server refused with CannotAttackFriendlySettlement.
  const friends = new Set(['ally']);

  it('offers an attack only on a hostile player\'s settlement', () => {
    expect(isAttackableSettlement({ ownerId: 'rival' }, 'me', friends)).toBe(true);
  });

  it('never on an own, a guildmate\'s or a peace partner\'s settlement', () => {
    expect(isAttackableSettlement({ ownerId: 'me' }, 'me', friends)).toBe(false);
    expect(isAttackableSettlement({ ownerId: 'ally' }, 'me', friends)).toBe(false);
    expect(isAttackableSettlement({ ownerId: 'rival', relation: 'guild' }, 'me', friends)).toBe(false);
    expect(isAttackableSettlement({ ownerId: 'rival', relation: 'treaty' }, 'me', friends)).toBe(false);
  });

  it('never on a settlement the client does not know', () => {
    expect(isAttackableSettlement(undefined, 'me', friends)).toBe(false);
  });
});
