// The 3D troop figures on the settlement map and the ground shade under them (troopShade.ts has the shapes and the why). Two
// parts, each placed by HexMapRenderer:
//
// - `ground`: the pool layer, one container between the borders and `terrainTop` in the top layer cache (HexMapRenderer's `topCache`,
//   so over the hex grounds and the water), clipped to the land hexes' top faces round the squads;
// - per army, one container inside `terrainTop` at its hex's depth (+`TROOP_Z`): the pool and backdrop again over that hex's own
//   top (masked by the top's alpha and faded with the top, the backdrop also by `backdropKeep`), the ground ring (troopRing.ts),
//   then the figures. So a building or a tree in front of the squad covers it, as it covers any other part of the hex behind it.
import { Container, Graphics, Sprite, Texture } from 'pixi.js';
import type { AxialCoord } from '../hex/coords';
import { loadAtlasCategory } from './atlas';
import { isoGridPosition, isoTopPoints } from '../hex/geometry';
import {
  BACKDROP_ALPHA,
  POOL_ALPHA,
  TROOP_SHADE_COLOR,
  UNIT_ANCHOR,
  backdropEllipse,
  backdropKeepAlpha,
  ellipseProfileAlpha,
  poolEllipse,
  type ShadeEllipse,
  type UnitFigureMeta,
} from './troopShade';
import { TROOP_RING_ALPHA, TROOP_RING_WIDTH_PX, ellipseDashes, ringEllipse } from './troopRing';

/** Above the hex's own top (0), its animation overlay (+0.5) and its front border edges (+0.6); below the next hex's top (+1). */
export const TROOP_Z = 0.7;

const PROFILE_SIZE = 128;
const FRAME_W = 200;
const FRAME_H = 300;
const FACE_Y = 140;

/** One army drawn as figures this frame. */
export interface TroopFigureDraw {
  id: string;
  /** World point the frame's anchor (`UNIT_ANCHOR`) lands on: the army's point, moved down to its front spot. */
  x: number;
  y: number;
  /** The frames, back to front, each moved by (dx, dy) frame px off the anchor (a mixed army's slots; 0 for a squad). */
  figures: ReadonlyArray<{ texture: Texture; dx: number; dy: number }>;
  /** All the figures' box and feet, in frame px as moved (`groupMeta`): what the shade is sized from. */
  meta: UnitFigureMeta;
  /** The squad's opacity (the send picker fades the armies it cannot send). */
  alpha: number;
  /** 0-1: how strongly the shade is drawn (`legBlend`); 0 draws none. */
  shade: number;
  /** The hex it is drawn with: its depth, and the top its shade lies over. */
  hex: AxialCoord;
  /** The land hexes its ground pool may fall on: its hexes and their neighbours, sea and lake left out. */
  poolHexes: readonly AxialCoord[];
  /** The ground ring: the owner colour, dashed while the army marches. */
  ring: { color: number; dashed: boolean };
}

/** The unit figure art: one frame per unit file, camera, squad tier and plain/banner pass (unitFigures.ts `unitFrameName`). */
export interface UnitFigureAtlas {
  frame(name: string): { texture: Texture; meta: UnitFigureMeta } | undefined;
}

/** Loads the `units` atlas category (3D_assets `scripts/build_atlas.py`). */
export async function loadUnitFigureAtlas(): Promise<UnitFigureAtlas> {
  const atlas = await loadAtlasCategory('units');
  return {
    frame(name) {
      const texture = atlas.textures[name];
      const meta = atlas.frameMeta[name]?.unit;
      return texture && meta ? { texture, meta } : undefined;
    },
  };
}

interface Entry {
  root: Container;
  overTop: Container;
  topMask: Sprite;
  topPool: Sprite;
  backWrap: Container;
  keepMask: Sprite;
  backdrop: Sprite;
  ring: Graphics;
  /** What `ring` was last drawn as (size, colour, dashes): it is redrawn only when that changes. */
  ringKey: string;
  figures: Sprite[];
}

function alphaTexture(alpha: Uint8ClampedArray, w: number, h: number): Texture {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  const image = ctx.createImageData(w, h);
  for (let i = 0; i < alpha.length; i++) {
    image.data[i * 4] = 255;
    image.data[i * 4 + 1] = 255;
    image.data[i * 4 + 2] = 255;
    image.data[i * 4 + 3] = alpha[i]!;
  }
  ctx.putImageData(image, 0, 0);
  return Texture.from(canvas);
}

/** Draws the ground ring `e` round (0, 0) in frame px: one ellipse, or its dashes. */
function drawRing(g: Graphics, e: ShadeEllipse, style: TroopFigureDraw['ring']) {
  g.clear();
  if (style.dashed) {
    for (const line of ellipseDashes(e.rx, e.ry)) {
      g.moveTo(line[0]![0], line[0]![1]);
      for (const [x, y] of line.slice(1)) g.lineTo(x, y);
    }
  } else {
    g.ellipse(0, 0, e.rx, e.ry);
  }
  g.stroke({ width: TROOP_RING_WIDTH_PX, color: style.color, alpha: TROOP_RING_ALPHA, cap: 'round' });
}

export class TroopFigureLayer {
  /** The pool layer: goes into the world stack right under `terrainTop`. */
  readonly ground = new Container();
  private groundPools = new Container();
  private groundMask = new Graphics();
  private groundSprites: Sprite[] = [];
  private entries = new Map<string, Entry>();
  private profile: Texture | null = null;
  private keep: Texture | null = null;
  private maskKey = '';

  /**
   * `tileW`/`tileH`: the hex's top face in world units (the renderer's TILE_W/TILE_H); the art is scaled by tileW / 200 like the
   * tiles.
   */
  private readonly tileW: number;
  private readonly tileH: number;

  constructor(tileW: number, tileH: number) {
    this.tileW = tileW;
    this.tileH = tileH;
    this.ground.label = 'troopPools';
    this.ground.addChild(this.groundPools, this.groundMask);
    this.groundPools.mask = this.groundMask;
  }

  private get scale(): number {
    return this.tileW / FRAME_W;
  }

  private textures(): { profile: Texture; keep: Texture } {
    this.profile ??= alphaTexture(ellipseProfileAlpha(PROFILE_SIZE), PROFILE_SIZE, PROFILE_SIZE);
    this.keep ??= alphaTexture(backdropKeepAlpha(), FRAME_W, FRAME_H);
    return { profile: this.profile, keep: this.keep };
  }

  /** Places an ellipse sprite: `e` in frame pixels of a unit whose anchor lands on (x, y). */
  private placeEllipse(sprite: Sprite, e: ShadeEllipse, x: number, y: number, alpha: number) {
    const s = this.scale;
    sprite.anchor.set(0.5);
    sprite.position.set(x + (e.cx - UNIT_ANCHOR.x) * s, y + (e.cy - UNIT_ANCHOR.y) * s);
    sprite.width = 2 * e.rx * s;
    sprite.height = 2 * e.ry * s;
    sprite.tint = TROOP_SHADE_COLOR;
    sprite.alpha = alpha;
  }

  /**
   * Draws `draws` this frame. `top` is the container the per-army parts go into (`terrainTop`, sorted by zIndex); `depthOf` the
   * hex depth key; `topSpriteAt` the sprite currently drawing a hex's top, if it has one.
   */
  sync(
    draws: readonly TroopFigureDraw[],
    top: Container,
    depthOf: (hex: AxialCoord) => number,
    topSpriteAt: (hex: AxialCoord) => Sprite | undefined,
  ) {
    const { profile, keep } = this.textures();
    const s = this.scale;
    const live = new Set<string>();
    const poolHexes = new Map<string, AxialCoord>();
    let pools = 0;

    for (const d of draws) {
      live.add(d.id);
      let e = this.entries.get(d.id);
      if (!e) {
        e = this.createEntry(profile, keep);
        this.entries.set(d.id, e);
      }
      if (e.root.parent !== top) top.addChild(e.root);
      e.root.zIndex = depthOf(d.hex) + TROOP_Z;

      while (e.figures.length < d.figures.length) e.figures.push(e.root.addChild(new Sprite()));
      while (e.figures.length > d.figures.length) e.figures.pop()!.destroy();
      d.figures.forEach((f, i) => {
        const sprite = e.figures[i]!;
        sprite.texture = f.texture;
        sprite.anchor.set(UNIT_ANCHOR.x / FRAME_W, UNIT_ANCHOR.y / FRAME_H);
        sprite.scale.set(s);
        sprite.position.set(d.x + f.dx * s, d.y + f.dy * s);
        sprite.alpha = d.alpha;
      });

      const ring = ringEllipse(d.meta);
      const ringKey = `${ring.rx.toFixed(1)},${ring.ry.toFixed(1)},${d.ring.color},${d.ring.dashed}`;
      if (ringKey !== e.ringKey) {
        e.ringKey = ringKey;
        drawRing(e.ring, ring, d.ring);
      }
      e.ring.scale.set(s);
      e.ring.position.set(d.x + (ring.cx - UNIT_ANCHOR.x) * s, d.y + (ring.cy - UNIT_ANCHOR.y) * s);
      e.ring.alpha = d.alpha;

      const pool = poolEllipse(d.meta);
      const ownTop = d.shade > 0 ? topSpriteAt(d.hex) : undefined;
      e.overTop.visible = !!ownTop;
      if (ownTop) {
        // The shade over the top darkens that top, so it fades with it (the fade on point, a rebuild's fade-in).
        e.overTop.alpha = ownTop.alpha;
        e.topMask.texture = ownTop.texture;
        e.topMask.position.copyFrom(ownTop.position);
        e.topMask.width = ownTop.width;
        e.topMask.height = ownTop.height;
        const grid = isoGridPosition(d.hex, this.tileW, this.tileH);
        e.keepMask.position.set(grid.x, grid.y - FACE_Y * s);
        e.keepMask.width = FRAME_W * s;
        e.keepMask.height = FRAME_H * s;
        this.placeEllipse(e.topPool, pool, d.x, d.y, POOL_ALPHA * d.shade * d.alpha);
        this.placeEllipse(e.backdrop, backdropEllipse(d.meta), d.x, d.y, BACKDROP_ALPHA * d.shade * d.alpha);
      }

      if (d.shade > 0) {
        let sprite = this.groundSprites[pools];
        if (!sprite) {
          sprite = new Sprite(profile);
          this.groundSprites.push(sprite);
          this.groundPools.addChild(sprite);
        }
        sprite.visible = true;
        this.placeEllipse(sprite, pool, d.x, d.y, POOL_ALPHA * d.shade * d.alpha);
        pools++;
        for (const h of d.poolHexes) poolHexes.set(`${h.q},${h.r}`, h);
      }
    }

    for (let i = pools; i < this.groundSprites.length; i++) this.groundSprites[i]!.visible = false;
    for (const [id, e] of this.entries) {
      if (live.has(id)) continue;
      e.root.destroy({ children: true });
      this.entries.delete(id);
    }
    this.syncGroundMask(poolHexes);
  }

  /** The clip of the pool layer: the top faces of `hexes`, redrawn only when that set changes. */
  private syncGroundMask(hexes: Map<string, AxialCoord>) {
    const key = [...hexes.keys()].sort().join(';');
    if (key === this.maskKey) return;
    this.maskKey = key;
    const g = this.groundMask;
    g.clear();
    const face = isoTopPoints(this.tileW, this.tileH);
    for (const h of hexes.values()) {
      const grid = isoGridPosition(h, this.tileW, this.tileH);
      g.poly(face.flatMap((p) => [grid.x + p.x, grid.y + p.y])).fill({ color: 0xffffff });
    }
  }

  private createEntry(profile: Texture, keep: Texture): Entry {
    const root = new Container();
    const overTop = new Container();
    const topMask = new Sprite();
    const topPool = new Sprite(profile);
    const backWrap = new Container();
    const keepMask = new Sprite(keep);
    const backdrop = new Sprite(profile);
    // The backdrop is kept where the hex's own top has pixels, faded out near the hex outline (`backdropKeep`); the pool only
    // where the top has pixels: where it has none, the pool layer under the tops already shows.
    backWrap.addChild(backdrop, keepMask);
    backWrap.setMask({ mask: keepMask, channel: 'alpha' });
    overTop.addChild(topPool, backWrap, topMask);
    overTop.setMask({ mask: topMask, channel: 'alpha' });
    const ring = new Graphics();
    root.addChild(overTop, ring);
    root.label = 'troopFigure';
    return { root, overTop, topMask, topPool, backWrap, keepMask, backdrop, ring, ringKey: '', figures: [] };
  }

  /** Removes every army's parts (the setting switched to simple troops, or the view left the settlement mode). */
  clear() {
    for (const e of this.entries.values()) e.root.destroy({ children: true });
    this.entries.clear();
    for (const sprite of this.groundSprites) sprite.visible = false;
    this.syncGroundMask(new Map());
  }

  destroy() {
    this.clear();
    this.ground.destroy({ children: true });
    this.profile?.destroy(true);
    this.keep?.destroy(true);
    this.profile = null;
    this.keep = null;
  }
}
