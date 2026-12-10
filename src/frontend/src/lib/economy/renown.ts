import type { RenownResponse } from '../../api/types';

/**
 * The account's renown `elapsedHours` after the server last reported it: the total keeps growing at the reported
 * `perHour` (the same real-time basis the resource stockpiles tick on), and `canFoundAnother` follows the grown total
 * against the reported threshold, exactly as `RenownThresholds.AllowsAnotherSettlement` decides it on the server.
 * Everything else (settlement count, threshold, pending feast renown) only changes with a refetch.
 */
export function projectRenown(base: RenownResponse, elapsedHours: number): RenownResponse {
  if (elapsedHours <= 0 || base.perHour <= 0) return base;
  const total = base.total + base.perHour * elapsedHours;
  return { ...base, total, canFoundAnother: total >= base.requiredForNextSettlement };
}

const MS_PER_HOUR = 3_600_000;

/**
 * What the HUD shows as the renown between two server answers: the last reported figure grown by `projectRenown`, but only while
 * the world's game time advances. A paused or maintenance world stops accruing renown on the server, so the projection freezes
 * where it stood when the clock stopped and goes on from there when it runs again. Times are `performance.now()` milliseconds.
 */
export interface RenownProjection {
  /** The server's figure, taken as of `now`. */
  set(renown: RenownResponse, now: number): void;
  /** Whether game time advances (the settlement response's `world.running`). */
  setRunning(running: boolean, now: number): void;
  /** The figure to show at `now`, or null before the server reported one. */
  project(now: number): RenownResponse | null;
  clear(): void;
}

export function createRenownProjection(): RenownProjection {
  let base: RenownResponse | null = null;
  let at = 0;
  let running = true;
  let frozenAt = 0;
  return {
    set(renown, now) {
      base = renown;
      at = now;
      frozenAt = now;
    },
    setRunning(next, now) {
      if (next === running) return;
      running = next;
      if (!next) {
        frozenAt = now;
      } else if (base) {
        // Re-base on resume: what grew until the clock stopped is kept, the stopped time does not count.
        base = projectRenown(base, (frozenAt - at) / MS_PER_HOUR);
        at = now;
      }
    },
    project(now) {
      return base ? projectRenown(base, ((running ? now : frozenAt) - at) / MS_PER_HOUR) : null;
    },
    clear() {
      base = null;
    },
  };
}
