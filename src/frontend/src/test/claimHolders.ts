// Test helpers for what the server sends about holders (`claim-holders`, `realm[].held`): runs of hexes.
import { hexesInRadius, type AxialCoord } from '../lib/hex/coords';

export interface Run {
  q: number;
  r: number;
  length: number;
}

/** The runs (`(q .. q + length - 1, r)`) covering exactly `hexes`, ordered by row then column. */
export function runsOf(hexes: Iterable<AxialCoord>): Run[] {
  const rows = new Map<number, number[]>();
  for (const { q, r } of hexes) rows.set(r, [...(rows.get(r) ?? []), q]);
  const runs: Run[] = [];
  for (const r of [...rows.keys()].sort((a, b) => a - b)) {
    const qs = [...new Set(rows.get(r))].sort((a, b) => a - b);
    let start = qs[0]!;
    let length = 1;
    for (const q of qs.slice(1)) {
      if (q === start + length) length++;
      else {
        runs.push({ q: start, r, length });
        start = q;
        length = 1;
      }
    }
    runs.push({ q: start, r, length });
  }
  return runs;
}

/** The hexes inside any of the discs. */
export function hexesOfDiscs(discs: ReadonlyArray<{ q: number; r: number; radius: number }>): AxialCoord[] {
  const seen = new Map<string, AxialCoord>();
  for (const d of discs) for (const c of hexesInRadius({ q: d.q, r: d.r }, d.radius)) seen.set(`${c.q},${c.r}`, c);
  return [...seen.values()];
}

/** A `claim-holders` entry: `settlementId` holds the hexes of `discs`. */
export function holderOfDiscs(
  settlementId: string,
  discs: ReadonlyArray<{ q: number; r: number; radius: number }>,
  realmId = settlementId,
) {
  return { settlementId, realmId, runs: runsOf(hexesOfDiscs(discs)) };
}

/** A `claim-holders` entry from explicit hexes. */
export function holderOfHexes(settlementId: string, hexes: Iterable<AxialCoord>, realmId = settlementId) {
  return { settlementId, realmId, runs: runsOf(hexes) };
}
