// The server's clock as the client estimates it. Instants the server sends (an army's `departedAt` / `arrivesAt`) are projected with
// "now"; if the client clock runs ahead, a timer armed for "the next hex crossing" fires before the server has counted the hex.
// The push stream's `resync` and `ping` events carry the server's unix ms (`PushEndpoints`); each gives one sample of
// `serverMs - receivedAtMs`. That underestimates the server clock by the one-way latency, so the corrected time runs slightly late,
// the safe direction. The largest of the last few samples is the one with the least latency.

/** How many of the latest samples the estimate is taken from. */
export const SERVER_CLOCK_SAMPLES = 5;

let samples: number[] = [];

/** One reading: the server said `serverMs` and it arrived when the client clock read `receivedAtMs`. */
export function noteServerTime(serverMs: number, receivedAtMs: number): void {
  if (!Number.isFinite(serverMs) || !Number.isFinite(receivedAtMs)) return;
  samples.push(serverMs - receivedAtMs);
  if (samples.length > SERVER_CLOCK_SAMPLES) samples.shift();
}

/** Server time minus client time in ms; 0 without a sample. */
export function serverClockOffsetMs(): number {
  return samples.length === 0 ? 0 : Math.max(...samples);
}

/** The server's current time (unix ms) by the estimate; the client clock until a sample exists. */
export function serverNow(): number {
  return Date.now() + serverClockOffsetMs();
}

/** Forgets the samples (the stream reconnected: a new connection may be on another route and clock). */
export function resetServerClock(): void {
  samples = [];
}
