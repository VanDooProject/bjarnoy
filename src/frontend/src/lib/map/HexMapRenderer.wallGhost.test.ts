// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { HexMapRenderer, type BuildGhost } from './HexMapRenderer';
import { WorldModel } from './WorldModel';
import { buildTileTextures, palisadeArtFor, type RiverArt } from './textures';
import type { RiverTile, Tile } from './types';
import { coordKey, type AxialCoord } from '../hex/coords';

/** The renderer's own path from a ghost to its art plan: buildGhostArt hands the line to terrainArtPlanAt. */
interface Internals {
  textures: ReturnType<typeof buildTileTextures> | null;
  terrainArtPlanAt(c: AxialCoord, tile: Tile, river: RiverTile | undefined, ghostLineWalls?: ReadonlySet<string>): { kind: string; art?: RiverArt };
  buildGhostArt(coord: AxialCoord, type: string, lineWalls: ReadonlySet<string>): unknown;
}

const flags = (...dirs: number[]) => [0, 1, 2, 3, 4, 5].map((d) => dirs.includes(d));
const piece = (...dirs: number[]) => palisadeArtFor({ wallNeighbours: flags(...dirs), coastalWater: false, gate: false });

function setup() {
  const model = new WorldModel();
  // Open grass everywhere (an empty model is sea), so every line hex is a land wall.
  model.getTile = (q: number, r: number) => ({ ...WorldModel.prototype.getTile.call(model, q, r), terrain: 'grass' }) as Tile;
  const renderer = new HexMapRenderer({ mode: 'settlement', worldModel: model } as never) as unknown as Internals;
  renderer.textures = buildTileTextures([]);
  const plans: { c: AxialCoord; art?: RiverArt }[] = [];
  const original = renderer.terrainArtPlanAt.bind(renderer);
  renderer.terrainArtPlanAt = (c, tile, river, lineWalls) => {
    const plan = original(c, tile, river, lineWalls);
    plans.push({ c, art: plan.art });
    return plan;
  };
  return { renderer, plans };
}

describe('HexMapRenderer wall ghosts', () => {
  // Three hexes running E (neighbors() direction 0), no wall built around them.
  const line: AxialCoord[] = [{ q: 0, r: 0 }, { q: 1, r: 0 }, { q: 2, r: 0 }];

  it('draws each ghost of a painted line as the piece it will be built as, turned to the line', () => {
    const { renderer, plans } = setup();
    const ghosts: BuildGhost[] = line.map((coord) => ({ coord, type: 'palisade', fits: true }));
    const lineWalls = new Set(ghosts.map((g) => coordKey(g.coord)));
    for (const g of ghosts) {
      try {
        renderer.buildGhostArt(g.coord, g.type, lineWalls);
      } catch {
        // The stand-in has no textures to draw with; only the plan the art is picked from matters here.
      }
    }

    expect(plans.map((p) => p.art)).toEqual([piece(0), piece(0, 3), piece(3)]);
  });
});
