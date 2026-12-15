import { TILE_H, TILE_W } from './tileSize';
import { isoGridPosition } from '../hex/geometry';
import type { Camera } from './camera';
import { visibleWorldRect } from './camera';

/** The backend takes at most this many island ids in one `islands` query. */
export const MAX_SUBSCRIBED_ISLANDS = 256;

/** How long the camera must rest before the islands on screen are noted (and the push stream possibly reopened). */
export const ISLAND_VIEW_DEBOUNCE_MS = 1000;

/**
 * The ids of the islands whose centre lies within `reachHexes` of the visible camera rectangle. An island reaches at most
 * `generation.islandMaxReach` hexes from its centre (the renderer culls the same way, `isIslandNearViewport`), so a centre
 * further out cannot show any part of the island. A reach of 0 (unknown) takes only islands whose centre is in view.
 */
export function islandsInView(
  islands: ReadonlyArray<{ id: string; q: number; r: number }>,
  camera: Camera,
  viewport: { width: number; height: number },
  reachHexes: number,
): string[] {
  if (viewport.width === 0 || viewport.height === 0) return [];
  const rect = visibleWorldRect(camera, viewport, Math.max(0, reachHexes) * TILE_W);
  const ids: string[] = [];
  for (const island of islands) {
    const grid = isoGridPosition({ q: island.q, r: island.r }, TILE_W, TILE_H);
    const x = grid.x + TILE_W / 2;
    const y = grid.y + TILE_H / 2;
    if (x >= rect.minX && x <= rect.maxX && y >= rect.minY && y <= rect.maxY) ids.push(island.id);
  }
  return ids;
}

/**
 * The islands this page session has shown, which the push stream and the world reads subscribe to. It only grows (until
 * `reset`, on a world change). The player's own islands are always part of it; of the shown ones the most recently shown
 * stay when the total would pass the cap.
 */
export class IslandSet {
  private own = new Set<string>();
  /** Insertion order = order of (re)showing, oldest first. */
  private shown = new Set<string>();

  private readonly cap: number;

  constructor(cap = MAX_SUBSCRIBED_ISLANDS) {
    this.cap = cap;
  }

  reset() {
    this.own.clear();
    this.shown.clear();
  }

  /** Notes islands now on screen; true when the subscribed set changed. */
  noteShown(ids: Iterable<string>): boolean {
    const before = this.key();
    for (const id of ids) {
      this.shown.delete(id);
      this.shown.add(id);
    }
    return this.key() !== before;
  }

  /** Notes the islands of the player's own settlements; true when the subscribed set changed. */
  noteOwn(ids: Iterable<string>): boolean {
    const before = this.key();
    for (const id of ids) this.own.add(id);
    return this.key() !== before;
  }

  /** The subscribed ids, sorted (a stable key), capped. */
  ids(): string[] {
    const room = Math.max(0, this.cap - this.own.size);
    const recent = [...this.shown].filter((id) => !this.own.has(id));
    const kept = room >= recent.length ? recent : recent.slice(recent.length - room);
    return [...new Set([...this.own, ...kept])].slice(0, this.cap).sort();
  }

  private key(): string {
    return this.ids().join(',');
  }
}
