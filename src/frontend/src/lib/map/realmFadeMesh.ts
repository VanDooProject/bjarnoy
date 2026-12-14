// The realm's wash and border line where they fade out toward the open sea (realmBorderWaterline's `washFade` / piece `fade`).
// A Graphics fill has one alpha per shape, so the fading shapes are drawn as meshes instead: every vertex carries its strength as
// the u coordinate into a 2x1 texture that runs from transparent to opaque white, and the texture's linear filtering blends between
// the vertices. One mesh per realm colour (its tint), rebuilt with the borders.
import { BufferImageSource, Container, MeshSimple, Texture } from 'pixi.js';
import type { Pt } from './convexPolygon';

/** Vertex strength 0..1 to the u coordinate between the two texel centres of the fade texture. */
export function fadeU(strength: number): number {
  return 0.25 + 0.5 * Math.min(1, Math.max(0, strength));
}

/** Triangles of one mesh, built up shape by shape: x/y pairs, strengths, and three indices per triangle. */
export interface FadeTriangles {
  positions: number[];
  strengths: number[];
  indices: number[];
}

export function emptyFadeTriangles(): FadeTriangles {
  return { positions: [], strengths: [], indices: [] };
}

/** A convex polygon as a fan around its centroid, which gets the mean strength of the points. */
export function addFadePolygon(out: FadeTriangles, points: readonly Pt[], strengths: readonly number[]): void {
  const n = points.length;
  if (n < 3) return;
  const base = out.strengths.length;
  let cx = 0;
  let cy = 0;
  let cs = 0;
  for (let i = 0; i < n; i++) {
    cx += points[i].x;
    cy += points[i].y;
    cs += strengths[i];
  }
  out.positions.push(cx / n, cy / n);
  out.strengths.push(cs / n);
  for (let i = 0; i < n; i++) {
    out.positions.push(points[i].x, points[i].y);
    out.strengths.push(strengths[i]);
    out.indices.push(base, base + 1 + i, base + 1 + ((i + 1) % n));
  }
}

/** A straight stroke `width` wide from `a` to `b` whose strength runs from `sa` to `sb`, times `alpha`. */
export function addFadeSegment(out: FadeTriangles, a: Pt, b: Pt, sa: number, sb: number, width: number, alpha: number): void {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len === 0) return;
  const nx = (-dy / len) * (width / 2);
  const ny = (dx / len) * (width / 2);
  const base = out.strengths.length;
  out.positions.push(a.x + nx, a.y + ny, b.x + nx, b.y + ny, b.x - nx, b.y - ny, a.x - nx, a.y - ny);
  out.strengths.push(sa * alpha, sb * alpha, sb * alpha, sa * alpha);
  out.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
}

let fadeTexture: Texture | null = null;

/** Transparent white on the left texel, opaque white on the right (premultiplied), blended linearly. */
function sharedFadeTexture(): Texture {
  if (!fadeTexture) {
    const source = new BufferImageSource({
      resource: new Uint8Array([0, 0, 0, 0, 255, 255, 255, 255]),
      width: 2,
      height: 1,
      alphaMode: 'premultiplied-alpha',
      scaleMode: 'linear',
      addressMode: 'clamp-to-edge',
    });
    fadeTexture = new Texture({ source });
  }
  return fadeTexture;
}

/** The fading shapes of one layer: one mesh per colour, kept between rebuilds and hidden while unused. */
export class RealmFadeLayer {
  readonly container = new Container();
  private readonly meshes = new Map<number, MeshSimple>();
  private batches = new Map<number, FadeTriangles>();

  constructor() {
    this.container.eventMode = 'none';
  }

  /** The triangles of `color`, for this rebuild. */
  trianglesFor(color: number): FadeTriangles {
    let t = this.batches.get(color);
    if (!t) {
      t = emptyFadeTriangles();
      this.batches.set(color, t);
    }
    return t;
  }

  /** Hands this rebuild's triangles to the meshes and starts the next rebuild empty. */
  commit(): void {
    for (const [color, mesh] of this.meshes) {
      if (!this.batches.has(color) && mesh.visible) mesh.visible = false;
    }
    for (const [color, t] of this.batches) {
      if (t.indices.length === 0) {
        const unused = this.meshes.get(color);
        if (unused?.visible) unused.visible = false;
        continue;
      }
      const vertices = new Float32Array(t.positions);
      const uvs = new Float32Array(t.strengths.length * 2);
      for (let i = 0; i < t.strengths.length; i++) {
        uvs[i * 2] = fadeU(t.strengths[i]);
        uvs[i * 2 + 1] = 0.5;
      }
      const indices = new Uint32Array(t.indices);
      let mesh = this.meshes.get(color);
      if (!mesh) {
        mesh = new MeshSimple({ texture: sharedFadeTexture(), vertices, uvs, indices });
        mesh.tint = color;
        mesh.eventMode = 'none';
        this.meshes.set(color, mesh);
        this.container.addChild(mesh);
      } else {
        mesh.geometry.positions = vertices;
        mesh.geometry.uvs = uvs;
        mesh.geometry.indices = indices;
        mesh.visible = true;
      }
    }
    this.batches = new Map();
  }
}
