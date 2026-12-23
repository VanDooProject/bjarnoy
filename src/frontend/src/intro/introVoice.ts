import type { BeatId, BeatMeta } from './beats/types';
import { ClipTrack, type ClipAudio } from './clipTrack';
import type { IntroLocale } from './introText';

/** Length of each voice clip in ms (ffprobe of `audio/<locale>/<n>-<beat>.mp3`); `introVoice.test.ts` checks them against the files. */
export const CLIP_MS: Record<IntroLocale, Record<BeatId, number>> = {
  en: { fire: 6113, prophecy: 6609, sending: 10998, ravens: 7967, hold: 8281, landfall: 1071 },
  de: { fire: 6766, prophecy: 7393, sending: 12513, ravens: 8673, hold: 8046, landfall: 1228 },
};

/** Silence after a clip before the next beat starts. */
export const VOICE_TAIL_MS = 800;

/** The beats with the player's language timing: each intro beat lasts its clip plus its tail (`tailMs`, else the
 * default tail). Hold and landfall keep their meta. */
export function beatsFor(locale: IntroLocale, beats: BeatMeta[]): BeatMeta[] {
  return beats.map((b) => (b.role === 'intro' ? { ...b, durationMs: CLIP_MS[locale][b.id] + (b.tailMs ?? VOICE_TAIL_MS) } : b));
}

/** Shortest hold: its clip plus the tail. */
export function holdMinMs(locale: IntroLocale): number {
  return CLIP_MS[locale].hold + VOICE_TAIL_MS;
}

/** Length of each piece of music in ms: its beat plus `MUSIC_RING_MS`, except the landfall, which ends with its beat. The hold
 * has one loop of the scene. `introVoice.test.ts` checks them against the files and the beats. */
export const MUSIC_MS: Record<IntroLocale, Record<BeatId, number>> = {
  en: { fire: 8413, prophecy: 8909, sending: 12498, ravens: 10267, hold: 13500, landfall: 6000 },
  de: { fire: 9066, prophecy: 9693, sending: 14013, ravens: 10973, hold: 13500, landfall: 6000 },
};

/** A piece of music rings out over the next one for this long. */
export const MUSIC_RING_MS = 1500;

const BEAT_ORDER: BeatId[] = ['fire', 'prophecy', 'sending', 'ravens', 'hold', 'landfall'];

type Urls = Partial<Record<BeatId, string>>;

// Hashed by Vite: `audio/<locale>/<n>-<beat>.mp3`.
const files = import.meta.glob<string>('./audio/*/*.mp3', { query: '?url', import: 'default', eager: true });
const CLIP_URLS: Partial<Record<IntroLocale, Urls>> = {};
for (const [path, url] of Object.entries(files)) {
  const m = /\/(en|de)\/\d+-([a-z]+)\.mp3$/.exec(path);
  if (!m) continue;
  (CLIP_URLS[m[1] as IntroLocale] ??= {})[m[2] as BeatId] = url;
}

// `music/<locale>/music-<beat>.mp3` for the beats that last as long as their voice clip, `music/music-<beat>.mp3` for the others.
const musicFiles = import.meta.glob<string>('./music/**/*.mp3', { query: '?url', import: 'default', eager: true });
const musicUrl = (locale: IntroLocale, beat: BeatId) => musicFiles[`./music/${locale}/music-${beat}.mp3`] ?? musicFiles[`./music/music-${beat}.mp3`];

export type VoiceAudio = ClipAudio;

export type VoiceState = 'playing' | 'paused' | 'stopped';

/** The part of the Web Audio API the volume uses (so tests can inject a fake). */
export interface VoiceGain {
  gain: { value: number };
  connect: (destination: unknown) => unknown;
}
export interface VoiceAudioContext {
  destination: unknown;
  state?: string;
  resume?: () => Promise<void>;
  close?: () => Promise<void>;
  createGain: () => VoiceGain;
  createMediaElementSource: (audio: never) => { connect: (node: unknown) => unknown };
}

export interface IntroVoiceOptions {
  locale: IntroLocale;
  /** initial sound state; off still plays the clips, muted */
  sound: boolean;
  createAudio?: (url: string) => VoiceAudio;
  /** the browser refused sound without a user gesture: the voice switched sound off */
  onSoundBlocked?: () => void;
  /** current clip / state changed (for the host's data attributes) */
  onStateChange?: (beat: BeatId | null, state: VoiceState) => void;
  /** a clip finished loading (or failed to); called once at the start with 0 loaded */
  onLoadProgress?: (loaded: number, total: number) => void;
  createAudioContext?: () => VoiceAudioContext;
}

/** The hold's music has two players, so one loop rings out over the start of the next. */
type MusicKey = BeatId | 'holdAgain';

/**
 * The sound of the landing intro: the narration clips and the music under them. Framework-free. Both start with their
 * beat and play on while the sound is off (muted), so turning the sound on simply unmutes them at the point the beat
 * has reached.
 */
export class IntroVoice {
  private readonly voice: ClipTrack<BeatId>;
  private readonly music: ClipTrack<MusicKey>;
  private sound: boolean;
  private current: BeatId | null = null;
  private state: VoiceState = 'stopped';
  private holdPlayer: MusicKey = 'hold';
  private disposed = false;
  private volume = 1;
  private audioContext: VoiceAudioContext | null = null;
  private gain: VoiceGain | null = null;
  private readonly opts: IntroVoiceOptions;

  constructor(opts: IntroVoiceOptions) {
    this.opts = opts;
    this.sound = opts.sound;
    const create = opts.createAudio ?? ((url: string): VoiceAudio => new Audio(url));
    const onBlocked = () => this.blocked();
    let loaded = 0;
    this.voice = new ClipTrack({ onBlocked, onSettled: () => opts.onLoadProgress?.(++loaded, this.voice.keys.length) });
    this.music = new ClipTrack({ onBlocked, ringMs: MUSIC_RING_MS });
    for (const beat of BEAT_ORDER) {
      const url = CLIP_URLS[opts.locale]?.[beat];
      if (url) this.voice.add(beat, create(url), CLIP_MS[opts.locale][beat]);
    }
    for (const beat of BEAT_ORDER) {
      const url = musicUrl(opts.locale, beat);
      if (!url) continue;
      this.music.add(beat, create(url), MUSIC_MS[opts.locale][beat]);
      if (beat === 'hold') this.music.add('holdAgain', create(url), MUSIC_MS[opts.locale].hold);
    }
    this.applyLevel();
    opts.onLoadProgress?.(0, this.voice.keys.length);
    // One after another, so they do not compete with each other (and the map tiles); the voice first, since the landfall waits for it.
    loadInOrder(this.voice, () => loadInOrder(this.music));
  }

  get soundOn(): boolean {
    return this.sound;
  }

  private emitState(): void {
    this.opts.onStateChange?.(this.current, this.state);
  }

  /** The beat started `offsetMs` ago (after a seek): its clip and its music play from there, muted while the sound is off. */
  enterBeat(beat: BeatId, offsetMs = 0): void {
    if (this.disposed) return;
    this.current = beat;
    this.state = 'playing';
    this.emitState();
    this.voice.enter(beat, offsetMs);
    this.holdPlayer = 'hold';
    this.music.enter(beat, offsetMs);
  }

  /** The hold's scene starts its loop again: so does the music. The narration is spoken once. */
  loopHold(): void {
    if (this.disposed || this.current !== 'hold') return;
    this.holdPlayer = this.holdPlayer === 'hold' ? 'holdAgain' : 'hold';
    this.music.enter(this.holdPlayer);
  }

  /** The browser only plays sound after a click: carry on muted. */
  private blocked(): void {
    if (this.disposed || !this.sound) return;
    this.sound = false;
    this.applyLevel();
    this.opts.onSoundBlocked?.();
  }

  /** Sound on/off: clip and music are already running in sync, so this only (un)mutes them. */
  setSound(on: boolean): void {
    this.sound = on;
    if (on) this.ensureGain();
    this.applyLevel();
  }

  /** Volume 0..1. Goes through Web Audio, since iOS Safari keeps `audio.volume` read-only. */
  setVolume(volume: number): void {
    this.volume = Math.max(0, Math.min(1, volume));
    this.ensureGain();
    this.applyLevel();
  }

  private get audios(): VoiceAudio[] {
    return [...this.voice.audios, ...this.music.audios];
  }

  private applyLevel(): void {
    if (this.gain) this.gain.gain.value = this.sound ? this.volume : 0;
    else for (const audio of this.audios) audio.muted = !this.sound;
  }

  /**
   * The first call happens in a user gesture, which is when an AudioContext may start: every clip and piece of music is
   * routed through one gain node from then on (their own `muted` stays off, since a muted element feeds the context silence).
   */
  private ensureGain(): void {
    if (this.disposed) return;
    if (!this.gain) {
      try {
        const create = this.opts.createAudioContext ?? defaultAudioContext;
        const ctx = create();
        const gain = ctx.createGain();
        gain.connect(ctx.destination);
        for (const audio of this.audios) {
          ctx.createMediaElementSource(audio as never).connect(gain);
          audio.muted = false;
        }
        this.audioContext = ctx;
        this.gain = gain;
      } catch {
        return; // no Web Audio: the players keep the muted switch and the volume has no effect
      }
    }
    if (this.audioContext?.state === 'suspended') this.audioContext.resume?.()?.catch(() => undefined);
  }

  pause(): void {
    if (this.state !== 'playing') return;
    this.state = 'paused';
    this.voice.pause();
    this.music.pause();
    this.emitState();
  }

  resume(): void {
    if (this.state !== 'paused') return;
    this.state = 'playing';
    this.voice.resume();
    this.music.resume();
    this.emitState();
  }

  /** Stops the current clip and the music; the next `enterBeat` plays again. */
  stop(): void {
    this.voice.stop();
    this.music.stop();
    this.current = null;
    this.state = 'stopped';
    this.emitState();
  }

  dispose(): void {
    if (this.disposed) return;
    this.stop();
    this.disposed = true;
    this.voice.dispose();
    this.music.dispose();
    this.audioContext?.close?.()?.catch(() => undefined);
    this.audioContext = null;
    this.gain = null;
  }
}

function loadInOrder<K extends string>(track: ClipTrack<K>, onDone?: () => void): void {
  const queue = track.keys;
  const next = (): void => {
    const key = queue.shift();
    if (key === undefined) onDone?.();
    else track.load(key, next);
  };
  next();
}

function defaultAudioContext(): VoiceAudioContext {
  const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) throw new Error('no Web Audio');
  return new Ctor() as unknown as VoiceAudioContext;
}
