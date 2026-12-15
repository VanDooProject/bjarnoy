// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { Container, Graphics, Sprite, Texture } from 'pixi.js';
import { TroopFigureLayer, type TroopFigureDraw } from './troopFigureLayer';

// jsdom has no 2D canvas; the shade's ellipse and keep textures only need one to be built.
vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
  () =>
    ({
      createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
      putImageData: () => {},
    }) as never,
);

const draw = (shade: number, ring: TroopFigureDraw['ring'] = { color: 0x3f7fe8, dashed: false }): TroopFigureDraw => ({
  id: 'a',
  x: 0,
  y: 0,
  figures: [{ texture: Texture.EMPTY, dx: 0, dy: 0 }],
  meta: { feet: [100, 186], box: [90, 150, 110, 190] },
  alpha: 1,
  shade,
  hex: { q: 0, r: 0 },
  poolHexes: [{ q: 0, r: 0 }],
  ring,
});

describe('TroopFigureLayer', () => {
  it("lays the shade over its hex's top at that top's alpha, so a faded top takes its shade with it", () => {
    const layer = new TroopFigureLayer(168, 97);
    const top = new Container();
    const ownTop = new Sprite();
    ownTop.alpha = 0.35;
    layer.sync([draw(1)], top, () => 0, () => ownTop);
    const root = top.children[0] as Container;
    const overTop = root.children[0]!;
    expect(overTop.visible).toBe(true);
    expect(overTop.alpha).toBe(0.35);
    ownTop.alpha = 1;
    layer.sync([draw(1)], top, () => 0, () => ownTop);
    expect(overTop.alpha).toBe(1);
  });

  it('draws no shade over the top of a hex that gives none', () => {
    const layer = new TroopFigureLayer(168, 97);
    const top = new Container();
    layer.sync([draw(0)], top, () => 0, () => new Sprite());
    expect((top.children[0] as Container).children[0]!.visible).toBe(false);
  });

  it('draws the ground ring between the shade over the top and the figures, round their feet, redrawn only when it changes', () => {
    const layer = new TroopFigureLayer(168, 97);
    const top = new Container();
    layer.sync([draw(0)], top, () => 0, () => undefined);
    const root = top.children[0] as Container;
    const ring = root.children[1] as Graphics;
    expect(ring).toBeInstanceOf(Graphics);
    expect(root.children[2]).toBeInstanceOf(Sprite);
    // The feet (100, 186) land on the army's point (0, 0); the frame is scaled by 168 / 200.
    expect([ring.position.x, ring.position.y]).toEqual([0, 0]);
    expect(ring.scale.x).toBeCloseTo(0.84);
    const clear = vi.spyOn(ring, 'clear');
    layer.sync([draw(0)], top, () => 0, () => undefined);
    expect(clear).not.toHaveBeenCalled();
    layer.sync([draw(0, { color: 0x3f7fe8, dashed: true })], top, () => 0, () => undefined);
    expect(clear).toHaveBeenCalledTimes(1);
  });
});
