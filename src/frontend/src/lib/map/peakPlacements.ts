// The peak plan (generationVersion 2, `peakRule.ts`) turned into what the peak renderer draws (`peakPieces.ts`).
// One implementation for demo and live mode: the water looks are derived from the island's river tiles, never from what the
// generator decided, so a server's rivers and a locally generated one give the same pieces.
import type { AxialCoord } from '../hex/coords';
import type { PeakBase, PeakPlacement } from './peakPieces';
import { PEAK_ROTATION_ORIENTATION } from './peakPieces';
import { PEAK_GORGE_LOOK, peakSideBase, type PeakPlan, type PeakPiece } from './peakRule';
import { TILE_ORIENTATIONS, type RiverTile } from './types';

const cellOf = ([q, r]: [number, number]): AxialCoord => ({ q, r });

/**
 * The placements of every piece of `plan`. A piece whose hex starts a river (a spring tile on a plan spring slot, leaving by the
 * slot's edge) is drawn as the slot's water look; a piece a river crosses at a gorge hex is drawn as the gorge look; any
 * other piece is drawn plain, with its own one-hex base where the catalogue gives it one. Every other hex a range exit leaves
 * draws the side base for its exits (`peakSideBase`): the rock band under an exit is base art, not part of the top sprite.
 */
export function peakPlacementsFor(plan: PeakPlan, riverAt: (q: number, r: number) => RiverTile | undefined): PeakPlacement[] {
  return plan.pieces.map((piece) => placementOf(plan, piece, riverAt));
}

function placementOf(plan: PeakPlan, piece: PeakPiece, riverAt: (q: number, r: number) => RiverTile | undefined): PeakPlacement {
  const covers = (q: number, r: number) => piece.cells.some(([cq, cr]) => cq === q && cr === r);
  const cells = piece.cells.map(cellOf);
  const exits = piece.exits.map((e) => ({ cell: { q: e.q, r: e.r }, direction: TILE_ORIENTATIONS[e.dir]! }));
  const rotation = PEAK_ROTATION_ORIENTATION[piece.rotation]!;

  for (const slot of plan.springs) {
    if (!covers(slot.cellQ, slot.cellR)) continue;
    const tile = riverAt(slot.cellQ, slot.cellR);
    const direction = TILE_ORIENTATIONS[slot.edge]!;
    if (tile?.shape !== 'spring' || tile.outDirection !== direction) continue;
    const orientation = PEAK_ROTATION_ORIENTATION[slot.rotation]!;
    return {
      piece: slot.look,
      anchor: { q: slot.anchorQ, r: slot.anchorR },
      orientation,
      cells,
      exits,
      outflow: { cell: { q: slot.cellQ, r: slot.cellR }, direction },
      bases: withSideBases(piece, [{ cell: { q: slot.cellQ, r: slot.cellR }, family: slot.base, orientation }]),
    };
  }

  const anchor = { q: piece.anchorQ, r: piece.anchorR };
  for (const gorge of plan.gorges) {
    if (!covers(gorge.q, gorge.r) || !riverAt(gorge.q, gorge.r)) continue;
    return {
      piece: PEAK_GORGE_LOOK,
      anchor,
      orientation: rotation,
      cells,
      exits,
      bases: withSideBases(piece, [
        { cell: { q: gorge.q, r: gorge.r }, family: gorge.base, orientation: PEAK_ROTATION_ORIENTATION[(piece.rotation + gorge.baseRot) % 6]! },
      ]),
    };
  }

  const own: PeakBase[] = piece.base
    ? [{ cell: anchor, family: piece.base, orientation: PEAK_ROTATION_ORIENTATION[(piece.rotation + piece.baseRot) % 6]! }]
    : [];
  return { piece: piece.name, anchor, orientation: rotation, cells, exits, bases: withSideBases(piece, own) };
}

/** `own` (the bases the piece or its look brings) plus the side base of every other hex a range exit leaves. */
function withSideBases(piece: PeakPiece, own: PeakBase[]): PeakBase[] {
  const dirsAt = new Map<string, { cell: AxialCoord; dirs: number[] }>();
  for (const e of piece.exits) {
    const key = `${e.q},${e.r}`;
    if (own.some((b) => b.cell.q === e.q && b.cell.r === e.r)) continue;
    const at = dirsAt.get(key) ?? { cell: { q: e.q, r: e.r }, dirs: [] };
    at.dirs.push(e.dir);
    dirsAt.set(key, at);
  }
  const bases = [...own];
  for (const { cell, dirs } of dirsAt.values()) {
    const side = peakSideBase(dirs);
    if (!side) throw new Error(`no peak side base for exits ${dirs.join(',')} of ${piece.name}`);
    bases.push({ cell, family: side.base, orientation: PEAK_ROTATION_ORIENTATION[side.rot]! });
  }
  return bases;
}
