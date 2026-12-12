import type { SpriteGeom } from './wastedIsland';

/** The bounding box of a composite of sprite boxes, in the composite's own pixel space. */
export interface ContainBounds {
  minX: number;
  minY: number;
  width: number;
  height: number;
}

/** The bounds of `boxes` (`fallback` when there are none). */
export function boundsOfBoxes(boxes: Iterable<SpriteGeom>, fallback: { width: number; height: number }): ContainBounds {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const box of boxes) {
    minX = Math.min(minX, box.left);
    minY = Math.min(minY, box.top);
    maxX = Math.max(maxX, box.left + box.width);
    maxY = Math.max(maxY, box.top + box.height);
  }
  if (!Number.isFinite(minX)) return { minX: 0, minY: 0, ...fallback };
  return { minX, minY, width: maxX - minX, height: maxY - minY };
}
