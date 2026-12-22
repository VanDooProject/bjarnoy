// The 3D troop figures on the settlement map, the grey spot round them (troopGrey.ts has the shapes and the why) and their ground
// ring (troopRing.ts). Two parts, each placed by HexMapRenderer:
//
// - `groundGrey`: one container in the ground layer cache, right over the hex grounds (HexMapRenderer's `groundCache`): per army on a
//   building or forest hex, the ground sprites of that hex and its six neighbours again, greyed to `GREY_GROUND_VALUE` inside the grey
//   circle and clipped to their top faces (not down their cliffs), so the hex's edge does not cut the circle off;
// - per army, one container inside `terrainTop` at its hex's depth (+`TROOP_Z`): that hex's top again (with its animation's overlays),
//   greyed to `GREY_TOP_VALUE` inside the grey circle and faded with the top, then the ground ring, then the figures. So a building or
//   a tree in front of the squad covers all of it, as it covers any other part of the hex behind it.
import { ColorMatrixFilter, Container, Graphics, Sprite, Texture } from 'pixi.js';
import { neighbors, type AxialCoord } from '../hex/coords';
import { loadAtlasCategory, type LoadedAtlas } from './atlas';
import { clipTimingOf, type ClipTiming } from './clipPlayback';
import { createAnimLoader, scannedAnimPages } from './textures';
import { plainFrameName } from './unitFigures';
import { isoGridPosition, isoTopPoints } from '../hex/geometry';
import {
  GREY_GROUND_VALUE,
  GREY_TOP_VALUE,
  UNIT_ANCHOR,
  discProfileAlpha,
  greyCircle,
  greyMatrix,
  unitFrameMeta,
  type FrameEllipse,
  type UnitFigureMeta,
} from './troopGrey';
import { TROOP_RING_ALPHA, TROOP_RING_WIDTH_PX, ellipseDashes, ringEllipse } from './troopRing';

/**
 * Above the hex's own top (0), its animation overlay (+0.5), its front border edges (+0.6) and its action loop (+0.75); below the
 * next hex's top (+1).
 */
export const TROOP_Z = 0.85;

const PROFILE_SIZE = 128;
const FRAME_W = 200;
const FRAME_H = 300;

/** One army drawn as figures this frame. */
export interface TroopFigureDraw {
  id: string;
  /** World point the frame's anchor (`UNIT_ANCHOR`) lands on: the army's point, moved down to its front spot. */
  x: number;
  y: number;
  /** The frames, back to front, each moved by (dx, dy) frame px off the anchor (a mixed army's slots; 0 for a squad). */
  figures: ReadonlyArray<{ texture: Texture; dx: number; dy: number }>;
  /** All the figures' box and feet, in frame px as moved (`groupMeta`): what the grey spot and the ring are sized from. */
  meta: UnitFigureMeta;
  /** The squad's opacity (the send picker fades the armies it cannot send). */
  alpha: number;
  /** 0-1: how strongly the grey spot is drawn (`legBlend`); 0 draws none. */
  grey: number;
  /** The hex it is drawn with: its depth, the top its grey spot lies on, and the centre of the grounds it greys. */
  hex: AxialCoord;
  /** The ground ring: the owner colour, dashed while the army marches. */
  ring: { color: number; dashed: boolean };
}

/** The unit figure art: one frame per unit file, camera, squad tier and plain/banner pass (unitFigures.ts `unitFrameName`). */
export interface UnitFigureAtlas {
  frame(name: string): { texture: Texture; meta: UnitFigureMeta } | undefined;
}

/**
 * Loads the `units` atlas category (3D_assets `scripts/build_atlas.py`). A frame it does not have is undefined: the army keeps its flag.
 * A banner frame (`variant001`) is sized by its plain twin's box, so the grey spot and the ring keep their size when an army is
 * selected and its banner bearer shows.
 */
export async function loadUnitFigureAtlas(): Promise<UnitFigureAtlas> {
  const atlas = await loadAtlasCategory('units');
  return {
    frame(name) {
      const texture = atlas.textures[name];
      const box = atlas.frameMeta[plainFrameName(name)]?.unit?.box;
      return texture && box ? { texture, meta: unitFrameMeta(box) } : undefined;
    },
  };
}

/** One unit's walk clip: the standing squad's rest image (shadow on the catcher) and the figures-only frames drawn over it. */
export interface UnitWalkClip {
  rest: Texture;
  frames: Texture[];
  timing: ClipTiming;
}

/**
 * The walk clips of the `units-anim` pages in `atlas`, keyed by their static sprite's name (the `units` frame `unitFrameName` builds).
 * A clip that is not an overlay, or whose rest image or any frame is not in `atlas`, is left out: the army draws its static sprite.
 */
export function unitWalkClipsOf(atlas: LoadedAtlas): Map<string, UnitWalkClip> {
  const out = new Map<string, UnitWalkClip>();
  for (const [key, clip] of Object.entries(atlas.clips)) {
    if (!clip.overlay || !clip.rest || clip.frames.length === 0) continue;
    const rest = atlas.textures[clip.rest];
    const frames = clip.frames.map((name) => atlas.textures[name]);
    if (!rest || frames.some((frame) => !frame)) continue;
    out.set(key, {
      rest,
      frames: frames as Texture[],
      timing: clipTimingOf({ ...clip, frameRects: frames }),
    });
  }
  return out;
}

const unitWalkLoader = createAnimLoader<undefined, Map<string, UnitWalkClip>>(
  'units-anim',
  () => Promise.resolve(undefined),
  (units) => scannedAnimPages('units-anim', units),
  (_statics, atlas) => unitWalkClipsOf(atlas),
);

/**
 * Loads the `units-anim` pages of `units` (`animUnit(family, camera)`) and hands out every walk clip loaded so far. A unit with no
 * clip there has none in the result: its army keeps drawing the static sprite.
 */
export function requestUnitWalkClips(units: Iterable<string>, onClips: (clips: ReadonlyMap<string, UnitWalkClip>) => void): Promise<void> {
  return unitWalkLoader.request(units, onClips);
}

/** The sprites drawing one hex: its top, an animation's overlay sprites over the top (bottom to top), and its ground. */
export interface HexSprites {
  top?: Sprite;
  overlays?: readonly Sprite[];
  base?: Sprite;
}

interface Entry {
  root: Container;
  /** The hex's top (and its animation's overlays) again, greyed, masked by `topCircle`. */
  greyTop: Container;
  topCopy: Sprite;
  overlayCopies: Sprite[];
  topCircle: Sprite;
  /**
   * In `groundGrey`: the grounds of the hex and its neighbours again (back to front), greyed, masked by `groundCircle`, clipped to
   * their top faces by `face`.
   */
  ground: Container;
  greyGround: Container;
  baseCopies: Sprite[];
  groundCircle: Sprite;
  face: Graphics;
  /** The hexes `face` was last drawn for. */
  faceKey: string;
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

function greyFilter(value: number): ColorMatrixFilter {
  const filter = new ColorMatrixFilter();
  filter.matrix = greyMatrix(value) as ColorMatrixFilter['matrix'];
  return filter;
}

/** Draws `copy` exactly where and as `source` draws. */
function copySprite(copy: Sprite, source: Sprite) {
  copy.texture = source.texture;
  copy.anchor.copyFrom(source.anchor);
  copy.scale.copyFrom(source.scale);
  copy.position.copyFrom(source.position);
}

/** Draws the ground ring `e` round (0, 0) in frame px: one ellipse, or its dashes. */
function drawRing(g: Graphics, e: FrameEllipse, style: TroopFigureDraw['ring']) {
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
  /** The greyed grounds: goes into the ground layer, right over the hex grounds. */
  readonly groundGrey = new Container();
  private entries = new Map<string, Entry>();
  private disc: Texture | null = null;
  private filters: { top: ColorMatrixFilter; ground: ColorMatrixFilter } | null = null;

  /**
   * `tileW`/`tileH`: the hex's top face in world units (the renderer's TILE_W/TILE_H); the art is scaled by tileW / 200 like the
   * tiles.
   */
  private readonly tileW: number;
  private readonly tileH: number;

  constructor(tileW: number, tileH: number) {
    this.tileW = tileW;
    this.tileH = tileH;
    this.groundGrey.label = 'troopGroundGrey';
  }

  private get scale(): number {
    return this.tileW / FRAME_W;
  }

  /** The grey circle's soft disc and the two grey filters, made the first time an army is drawn. */
  private resources(): { disc: Texture; filters: { top: ColorMatrixFilter; ground: ColorMatrixFilter } } {
    this.disc ??= alphaTexture(discProfileAlpha(PROFILE_SIZE), PROFILE_SIZE, PROFILE_SIZE);
    this.filters ??= { top: greyFilter(GREY_TOP_VALUE), ground: greyFilter(GREY_GROUND_VALUE) };
    return { disc: this.disc, filters: this.filters };
  }

  /** Places the grey circle's mask: `c` in frame pixels of a unit whose anchor lands on (x, y). */
  private placeCircle(sprite: Sprite, c: { cx: number; cy: number; r: number }, x: number, y: number) {
    const s = this.scale;
    sprite.anchor.set(0.5);
    sprite.position.set(x + (c.cx - UNIT_ANCHOR.x) * s, y + (c.cy - UNIT_ANCHOR.y) * s);
    sprite.width = 2 * c.r * s;
    sprite.height = 2 * c.r * s;
  }

  /**
   * Draws `draws` this frame. `top` is the container the per-army parts go into (`terrainTop`, sorted by zIndex); `depthOf` the
   * hex depth key; `spritesAt` the sprites currently drawing a hex (asked for the army's hex and, for the grounds, its neighbours).
   */
  sync(draws: readonly TroopFigureDraw[], top: Container, depthOf: (hex: AxialCoord) => number, spritesAt: (hex: AxialCoord) => HexSprites) {
    const { disc, filters } = this.resources();
    const s = this.scale;
    const live = new Set<string>();

    for (const d of draws) {
      live.add(d.id);
      let e = this.entries.get(d.id);
      if (!e) {
        e = this.createEntry(disc, filters);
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

      const own = d.grey > 0 ? spritesAt(d.hex) : {};
      const circle = greyCircle(d.meta);
      e.greyTop.visible = !!own.top;
      if (own.top) {
        copySprite(e.topCopy, own.top);
        const overlays = own.overlays ?? [];
        while (e.overlayCopies.length < overlays.length) e.overlayCopies.push(e.greyTop.addChildAt(new Sprite(), e.overlayCopies.length + 1));
        e.overlayCopies.forEach((copy, i) => {
          const overlay = overlays[i];
          copy.visible = !!overlay;
          if (overlay) copySprite(copy, overlay);
        });
        this.placeCircle(e.topCircle, circle, d.x, d.y);
        // The grey copy fades with the top it lies on (the fade on point, a rebuild's fade-in).
        e.greyTop.alpha = d.grey * d.alpha * own.top.alpha;
      }
      // The grounds: the hex's own and its neighbours', back to front like the ground layer draws them.
      const grounds =
        d.grey > 0
          ? [d.hex, ...neighbors(d.hex)]
              .map((hex) => ({ hex, base: hex === d.hex ? own.base : spritesAt(hex).base }))
              .filter((g): g is { hex: AxialCoord; base: Sprite } => !!g.base)
              .sort((a, b) => depthOf(a.hex) - depthOf(b.hex))
          : [];
      e.ground.visible = grounds.length > 0;
      if (grounds.length > 0) {
        if (e.ground.parent !== this.groundGrey) this.groundGrey.addChild(e.ground);
        while (e.baseCopies.length < grounds.length) e.baseCopies.push(e.greyGround.addChildAt(new Sprite(), e.baseCopies.length));
        while (e.baseCopies.length > grounds.length) e.baseCopies.pop()!.destroy();
        grounds.forEach((g, i) => copySprite(e!.baseCopies[i]!, g.base));
        this.placeCircle(e.groundCircle, circle, d.x, d.y);
        const faceKey = grounds.map((g) => `${g.hex.q},${g.hex.r}`).join(';');
        if (faceKey !== e.faceKey) {
          e.faceKey = faceKey;
          e.face.clear();
          for (const g of grounds) {
            const grid = isoGridPosition(g.hex, this.tileW, this.tileH);
            e.face.poly(isoTopPoints(this.tileW, this.tileH).flatMap((p) => [grid.x + p.x, grid.y + p.y]));
          }
          e.face.fill({ color: 0xffffff });
        }
        e.greyGround.alpha = d.grey * d.alpha;
      }
    }

    for (const [id, e] of this.entries) {
      if (live.has(id)) continue;
      this.destroyEntry(e);
      this.entries.delete(id);
    }
  }

  private createEntry(disc: Texture, filters: { top: ColorMatrixFilter; ground: ColorMatrixFilter }): Entry {
    const root = new Container();
    root.label = 'troopFigure';

    const topCopy = new Sprite();
    const topCircle = new Sprite(disc);
    const greyTop = new Container();
    greyTop.addChild(topCopy, topCircle);
    greyTop.setMask({ mask: topCircle, channel: 'alpha' });
    greyTop.filters = [filters.top];

    const groundCircle = new Sprite(disc);
    const greyGround = new Container();
    greyGround.addChild(groundCircle);
    greyGround.setMask({ mask: groundCircle, channel: 'alpha' });
    greyGround.filters = [filters.ground];
    // A ground sprite reaches below its face (the cliff a hex shows at the island's edge): the grey stays on the faces themselves.
    const face = new Graphics();
    const ground = new Container();
    ground.addChild(greyGround, face);
    ground.mask = face;

    const ring = new Graphics();
    root.addChild(greyTop, ring);
    return { root, greyTop, topCopy, overlayCopies: [], topCircle, ground, greyGround, baseCopies: [], groundCircle, face, faceKey: '', ring, ringKey: '', figures: [] };
  }

  private destroyEntry(e: Entry) {
    e.root.destroy({ children: true });
    e.ground.destroy({ children: true });
  }

  /** Removes every army's parts (the setting switched to simple troops, or the view left the settlement mode). */
  clear() {
    for (const e of this.entries.values()) this.destroyEntry(e);
    this.entries.clear();
  }

  destroy() {
    this.clear();
    this.groundGrey.destroy({ children: true });
    this.disc?.destroy(true);
    this.disc = null;
    this.filters?.top.destroy();
    this.filters?.ground.destroy();
    this.filters = null;
  }
}
