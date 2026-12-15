// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { Container, Graphics, Sprite, Texture } from 'pixi.js';
import { TroopFigureLayer, type HexSprites, type TroopFigureDraw } from './troopFigureLayer';

// jsdom has no 2D canvas; the grey circle's disc texture only needs one to be built.
vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
  () =>
    ({
      createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
      putImageData: () => {},
    }) as never,
);

const draw = (grey: number, ring: TroopFigureDraw['ring'] = { color: 0x3f7fe8, dashed: false }): TroopFigureDraw => ({
  id: 'a',
  x: 0,
  y: 0,
  figures: [{ texture: Texture.EMPTY, dx: 0, dy: 0 }],
  meta: { feet: [100, 186], box: [90, 150, 110, 190] },
  alpha: 1,
  grey,
  hex: { q: 0, r: 0 },
  ring,
});

function hexSprites(): Required<Omit<HexSprites, 'overlays'>> {
  const top = new Sprite();
  top.position.set(-84, -120);
  top.scale.set(0.84);
  const base = new Sprite();
  base.position.set(-84, -118);
  return { top, base };
}

/** The parts the layer draws for its one army: [grey top, ring, figures...] in the top container, the greyed ground in `groundGrey`. */
function parts(layer: TroopFigureLayer, top: Container) {
  const root = top.children[0] as Container;
  const greyTop = root.children[0] as Container;
  const ground = layer.groundGrey.children[0] as Container | undefined;
  return { root, greyTop, topCopy: greyTop.children[0] as Sprite, ring: root.children[1] as Graphics, ground };
}

describe('TroopFigureLayer', () => {
  it("lays a grey copy of the hex's top over it, where the top draws, faded with that top", () => {
    const layer = new TroopFigureLayer(168, 97);
    const top = new Container();
    const own = hexSprites();
    own.top.alpha = 0.35;
    layer.sync([draw(1)], top, () => 0, () => own);
    const { greyTop, topCopy } = parts(layer, top);
    expect(greyTop.visible).toBe(true);
    expect(greyTop.filters).toHaveLength(1);
    expect([topCopy.position.x, topCopy.position.y, topCopy.scale.x]).toEqual([-84, -120, 0.84]);
    expect(greyTop.alpha).toBe(0.35);
    own.top.alpha = 1;
    layer.sync([draw(0.5)], top, () => 0, () => own);
    expect(greyTop.alpha).toBe(0.5);
  });

  it("copies the top's animation overlays over the top copy, bottom to top, under the circle, and hides a copy whose overlay is gone", () => {
    const layer = new TroopFigureLayer(168, 97);
    const top = new Container();
    const ambient = new Sprite();
    ambient.position.set(-84, -121);
    const action = new Sprite();
    action.position.set(-84, -122);
    const own: HexSprites = { ...hexSprites(), overlays: [ambient, action] };
    layer.sync([draw(1)], top, () => 0, () => own);
    const { greyTop } = parts(layer, top);
    const [, ambientCopy, actionCopy, circle] = greyTop.children as Sprite[];
    expect(greyTop.children).toHaveLength(4);
    expect([ambientCopy!.position.y, actionCopy!.position.y]).toEqual([-121, -122]);
    expect(circle).toBe(greyTop.mask);
    layer.sync([draw(1)], top, () => 0, () => ({ ...own, overlays: [ambient] }));
    expect([ambientCopy!.visible, actionCopy!.visible]).toEqual([true, false]);
  });

  it("greys the grounds of the hex and its neighbours in the ground layer, back to front, clipped to their faces", () => {
    const layer = new TroopFigureLayer(168, 97);
    const top = new Container();
    const own = hexSprites();
    // Every hex has a ground at its own y; the hex (1, 0) has none (off the map).
    const spritesAt = (hex: { q: number; r: number }): HexSprites => {
      if (hex.q === 0 && hex.r === 0) return own;
      if (hex.q === 1 && hex.r === 0) return {};
      const base = new Sprite();
      base.position.set(hex.q, 10 * hex.r);
      return { top: new Sprite(), base };
    };
    // Depth grows with r, then q: the order the ground layer draws them in.
    layer.sync([draw(1)], top, (h) => h.r * 10 + h.q, spritesAt);
    const { ground, topCopy } = parts(layer, top);
    expect(ground?.visible).toBe(true);
    const face = ground!.mask as Graphics;
    expect(face).toBeInstanceOf(Graphics);
    const greyGround = ground!.children[0] as Container;
    expect(greyGround.filters).toHaveLength(1);
    // Six grounds (the hex's own and five neighbours), then the circle that masks them.
    const copies = greyGround.children.slice(0, -1) as Sprite[];
    expect(copies.map((c) => [c.position.x, c.position.y])).toEqual([
      [0, -10],
      [1, -10],
      [-1, 0],
      [-84, -118],
      [-1, 10],
      [0, 10],
    ]);
    // Only the army's own top is greyed: the neighbours' tops keep their colour.
    expect([topCopy.position.x, topCopy.position.y]).toEqual([-84, -120]);
    // The faces are drawn once and kept while the hexes stay the same.
    const clear = vi.spyOn(face, 'clear');
    layer.sync([draw(1)], top, (h) => h.r * 10 + h.q, spritesAt);
    expect(clear).not.toHaveBeenCalled();
  });

  it('draws no grey on a hex that gives none, and asks for no sprites there', () => {
    const layer = new TroopFigureLayer(168, 97);
    const top = new Container();
    const spritesAt = vi.fn(hexSprites);
    layer.sync([draw(0)], top, () => 0, spritesAt);
    expect(spritesAt).not.toHaveBeenCalled();
    expect(parts(layer, top).greyTop.visible).toBe(false);
    expect(layer.groundGrey.children).toHaveLength(0);
  });

  it('draws the ground ring between the grey top and the figures, round their feet, redrawn only when it changes', () => {
    const layer = new TroopFigureLayer(168, 97);
    const top = new Container();
    layer.sync([draw(0)], top, () => 0, () => ({}));
    const { root, ring } = parts(layer, top);
    expect(ring).toBeInstanceOf(Graphics);
    expect(root.children[2]).toBeInstanceOf(Sprite);
    // The feet (100, 186) land on the army's point (0, 0); the frame is scaled by 168 / 200.
    expect([ring.position.x, ring.position.y]).toEqual([0, 0]);
    expect(ring.scale.x).toBeCloseTo(0.84);
    const clear = vi.spyOn(ring, 'clear');
    layer.sync([draw(0)], top, () => 0, () => ({}));
    expect(clear).not.toHaveBeenCalled();
    layer.sync([draw(0, { color: 0x3f7fe8, dashed: true })], top, () => 0, () => ({}));
    expect(clear).toHaveBeenCalledTimes(1);
  });

  it("removes an army's parts from both layers when it is gone", () => {
    const layer = new TroopFigureLayer(168, 97);
    const top = new Container();
    layer.sync([draw(1)], top, () => 0, hexSprites);
    layer.sync([], top, () => 0, hexSprites);
    expect(top.children).toHaveLength(0);
    expect(layer.groundGrey.children).toHaveLength(0);
  });
});
