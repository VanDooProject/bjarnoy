// A tile's two animation loops (3D_assets README "Two loops: ambient and
// action"): a pass with an `anim_loop = "action"` part ships a second clip,
// `<static>_action`, next to its ordinary (ambient) clip. Both share one rest
// image; the game draws `rest -> ambient frame -> action frame` and plays the
// action clip on a clock of its own, so it can pause between cycles and be
// held on frame 0 (the idle pose) while the ambient loop keeps running.
//
// Kept free of `atlas.ts`/`textures.ts` imports (structural types only) so
// both `textures.ts` and `giantTiles.ts` can classify clips through it without
// an import cycle.

/** One playable loop resolved to frame values: what the renderer advances on its own clock. */
export interface ClipLoop<T> {
  textures: T[];
  fps: number;
  playback: 'loop' | 'pingpong';
  pause: number;
}

/** The manifest fields a clip classifier reads (a structural subset of `AtlasClip`). */
export interface LoopClipFields {
  frames: string[];
  fps: number;
  playback: 'loop' | 'pingpong';
  pause?: number;
  overlay?: boolean;
  rest?: string;
  loop?: 'ambient' | 'action';
}

/** True for a pass's action clip (`loop: "action"`); ambient clips and single-loop clips (no `loop` field) are false. */
export function isActionClip(clip: Pick<LoopClipFields, 'loop'>): boolean {
  return clip.loop === 'action';
}

/**
 * A clip's frames and (for an overlay clip) its rest image, resolved through
 * `resolveFrame`; `undefined` when any of them does not resolve (a page that
 * failed to parse), or when an overlay clip names no rest image - drawing
 * parts-only frames without their rest would show a half-built building, so
 * the caller drops the whole clip and keeps the static top texture.
 */
export function resolveClip<T>(
  clip: LoopClipFields,
  resolveFrame: (name: string) => T | undefined,
): (ClipLoop<T> & { rest?: T }) | undefined {
  const frameValues = clip.frames.map(resolveFrame);
  if (frameValues.some((v) => v === undefined)) return undefined;
  let rest: T | undefined;
  if (clip.overlay) {
    if (!clip.rest) return undefined;
    rest = resolveFrame(clip.rest);
    if (rest === undefined) return undefined;
  }
  return { textures: frameValues as T[], fps: clip.fps, playback: clip.playback, pause: clip.pause ?? 0, rest };
}

/**
 * `entry` (the ambient clip of the same orientation/level/part, if any) with
 * `action` attached as its `action` loop. An action clip is always an overlay
 * clip (its frames hold only the action parts), so one without a rest image
 * is dropped and `entry` comes back unchanged. A pass with no ambient clip (all
 * of its animated parts are action parts) becomes an entry with no ambient
 * frames (`textures: []`), the action clip's rest image and its `action`; its
 * own fps/playback/pause are the action clip's, unused while `textures` is empty.
 */
export function withActionLoop<T, E extends ClipLoop<T> & { rest?: T; action?: ClipLoop<T> }>(
  entry: E | undefined,
  action: ClipLoop<T> & { rest?: T },
): E | (ClipLoop<T> & { rest?: T; action: ClipLoop<T> }) | undefined {
  if (action.rest === undefined) return entry;
  const loop: ClipLoop<T> = { textures: action.textures, fps: action.fps, playback: action.playback, pause: action.pause };
  if (entry) return { ...entry, action: loop };
  return { textures: [], fps: action.fps, playback: action.playback, pause: action.pause, rest: action.rest, action: loop };
}
