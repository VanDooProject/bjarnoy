/** The part of HTMLAudioElement a track uses (so tests can inject a fake). */
export type ClipAudio = Pick<
  HTMLAudioElement,
  'preload' | 'muted' | 'volume' | 'ended' | 'currentTime' | 'readyState' | 'src' | 'play' | 'pause' | 'load' | 'addEventListener' | 'removeEventListener'
>;

export interface ClipTrackOptions<K extends string> {
  /** The browser refused to play with sound; the host mutes, then the clip is started once more. */
  onBlocked: () => void;
  /** A clip finished loading (or failed to); called once per clip. */
  onSettled?: (key: K) => void;
  /**
   * How much longer each clip is than its part. When the next clip starts, one that has played its part rings out over
   * it, and one that is cut short fades. Without it a clip stops dead with its part.
   */
  ringMs?: number;
}

interface Clip {
  audio: ClipAudio;
  lengthMs: number;
  loadStarted: boolean;
  fade: ReturnType<typeof setInterval> | null;
}

const HAVE_FUTURE_DATA = 3;
const FADE_MS = 400;
const FADE_STEPS = 10;
/** Timers may fire this much early. */
const TIMER_SLACK_MS = 50;

/**
 * Clips that play one after another, each in step with a part of the intro. Framework-free. A clip that is still loading
 * joins at the point its part has reached, and time spent paused does not count.
 */
export class ClipTrack<K extends string> {
  private readonly clips = new Map<K, Clip>();
  /** Clips whose part is over and that are still ringing out. */
  private readonly ringing = new Set<Clip>();
  private current: K | null = null;
  private startedAt = 0;
  private pausedAt: number | null = null;
  private cancelWait: (() => void) | null = null;
  private readonly opts: ClipTrackOptions<K>;

  constructor(opts: ClipTrackOptions<K>) {
    this.opts = opts;
  }

  add(key: K, audio: ClipAudio, lengthMs: number): void {
    audio.preload = 'none';
    this.clips.set(key, { audio, lengthMs, loadStarted: false, fade: null });
  }

  get keys(): K[] {
    return [...this.clips.keys()];
  }

  get audios(): ClipAudio[] {
    return [...this.clips.values()].map((c) => c.audio);
  }

  /** Starts loading a clip; `onDone` also runs when it has loaded or failed before, or is loading already. */
  load(key: K, onDone?: () => void): void {
    const clip = this.clips.get(key);
    if (!clip || clip.loadStarted) return onDone?.();
    clip.loadStarted = true;
    const { audio } = clip;
    let settled = false;
    const done = () => {
      audio.removeEventListener('canplaythrough', done);
      audio.removeEventListener('error', done);
      if (settled) return;
      settled = true;
      this.opts.onSettled?.(key);
      onDone?.();
    };
    audio.addEventListener('canplaythrough', done);
    audio.addEventListener('error', done);
    audio.preload = 'auto';
    audio.load();
    if (audio.readyState >= 4) done();
  }

  /** The part of `key` started `offsetMs` ago (more than 0 after a seek): its clip plays from there. */
  enter(key: K, offsetMs = 0): void {
    this.leave();
    this.current = key;
    this.startedAt = Date.now() - offsetMs;
    this.pausedAt = null;
    const clip = this.clips.get(key);
    if (!clip) return;
    this.silence(clip); // it may still be fading or ringing from its last turn
    this.load(key);
    if (offsetMs >= clip.lengthMs) return; // the clip is over by then
    const { audio } = clip;
    if (audio.readyState >= HAVE_FUTURE_DATA) {
      seekTo(audio, offsetMs);
      this.play(clip);
      return;
    }
    // not loaded yet: join at the point the part has reached once it is
    const ready = () => {
      audio.removeEventListener('canplay', ready);
      this.cancelWait = null;
      const elapsed = this.elapsedMs();
      if (elapsed >= clip.lengthMs) return;
      seekTo(audio, elapsed);
      if (this.pausedAt === null) this.play(clip); // else resume() plays it
    };
    audio.addEventListener('canplay', ready);
    this.cancelWait = () => audio.removeEventListener('canplay', ready);
  }

  pause(): void {
    if (this.pausedAt !== null) return;
    this.pausedAt = Date.now();
    this.currentClip()?.audio.pause();
    for (const clip of this.clips.values()) if (clip.fade !== null) this.silence(clip);
    for (const clip of this.ringing) clip.audio.pause();
  }

  resume(): void {
    if (this.pausedAt === null) return;
    this.startedAt += Date.now() - this.pausedAt;
    this.pausedAt = null;
    const clip = this.currentClip();
    // a clip still loading starts by itself once ready
    if (clip && !this.cancelWait && this.elapsedMs() < clip.lengthMs && clip.audio.readyState >= HAVE_FUTURE_DATA) this.play(clip);
    for (const tail of this.ringing) if (!tail.audio.ended) this.play(tail);
  }

  /** Stops everything at once; the next `enter` plays again. */
  stop(): void {
    this.cancelWait?.();
    this.cancelWait = null;
    this.current = null;
    this.pausedAt = null;
    for (const clip of this.clips.values()) this.silence(clip);
  }

  dispose(): void {
    this.stop();
    for (const { audio } of this.clips.values()) audio.src = '';
    this.clips.clear();
  }

  private currentClip(): Clip | undefined {
    return this.current === null ? undefined : this.clips.get(this.current);
  }

  private elapsedMs(): number {
    return (this.pausedAt ?? Date.now()) - this.startedAt;
  }

  /** The part of the current clip is over, or something else takes its place. */
  private leave(): void {
    this.cancelWait?.();
    this.cancelWait = null;
    const paused = this.pausedAt !== null;
    if (paused) for (const tail of [...this.ringing]) this.silence(tail); // a seek while paused: nothing to ring out over
    const clip = this.currentClip();
    if (!clip) return;
    const { ringMs } = this.opts;
    if (ringMs === undefined || paused) this.silence(clip);
    else if (this.elapsedMs() >= clip.lengthMs - ringMs - TIMER_SLACK_MS) this.ringing.add(clip);
    else this.fadeOut(clip);
  }

  private fadeOut(clip: Clip): void {
    let step = FADE_STEPS;
    clip.fade = setInterval(() => {
      step--;
      if (step > 0) clip.audio.volume = step / FADE_STEPS;
      else this.silence(clip);
    }, FADE_MS / FADE_STEPS);
  }

  /** Stops a clip and puts it back to its start and full volume. */
  private silence(clip: Clip): void {
    if (clip.fade !== null) clearInterval(clip.fade);
    clip.fade = null;
    this.ringing.delete(clip);
    clip.audio.pause();
    clip.audio.volume = 1;
    seekTo(clip.audio, 0);
  }

  private play(clip: Clip): void {
    clip.audio.play()?.catch((error: unknown) => {
      if (!(error instanceof Error) || error.name !== 'NotAllowedError') return;
      // sound before any click: carry on muted
      this.opts.onBlocked();
      if (this.pausedAt === null && (clip === this.currentClip() || this.ringing.has(clip))) clip.audio.play()?.catch(() => undefined);
    });
  }
}

function seekTo(audio: ClipAudio, ms: number): void {
  // a seek to where it already is would still make the element buffer again, and the start of the clip would be lost
  if (audio.currentTime === ms / 1000) return;
  try {
    audio.currentTime = ms / 1000;
  } catch {
    // not seekable before its metadata is there; it starts at 0 anyway
  }
}
