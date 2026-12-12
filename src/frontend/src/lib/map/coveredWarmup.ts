export interface CoveredWarmupDeps {
  /** True while the map is covered and could draw (mounted, not destroyed, tab visible). */
  isCovered: () => boolean;
  /** Draws one frame; false when nothing was drawn (a paced ticker skips an update that comes too soon after its last frame). */
  render: () => boolean;
  requestFrame: (cb: () => void) => number;
  cancelFrame: (id: number) => void;
}

/**
 * While an opaque surface covers the map its ticker is stopped. Content that
 * arrives then (the first mount, atlas pages, rebuilds) is still drawn once,
 * so shader programs and textures reach the GPU behind the cover rather than
 * all in the first frame after it closes.
 */
export class CoveredWarmup {
  private pending: number | null = null;

  private readonly deps: CoveredWarmupDeps;

  constructor(deps: CoveredWarmupDeps) {
    this.deps = deps;
  }

  request() {
    if (this.pending !== null || !this.deps.isCovered()) return;
    this.pending = this.deps.requestFrame(() => {
      this.pending = null;
      // Not drawn: try again on the next frame, until it draws or the cover lifts.
      if (this.deps.isCovered() && !this.deps.render()) this.request();
    });
  }

  cancel() {
    if (this.pending === null) return;
    this.deps.cancelFrame(this.pending);
    this.pending = null;
  }
}
