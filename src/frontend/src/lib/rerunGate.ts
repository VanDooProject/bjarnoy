/**
 * Keeps a fetch from starting on top of one still running, without losing a change that arrived meanwhile: a caller that knows
 * something changed (a push event) asks for one more run when the one in flight is done, since that one may have read before the change.
 * One gate per fetch (`fetchFogMask`, `fetchFogOverview`).
 */
export class RerunGate {
  private busy = false;
  private rerun = false;

  /** Starts a run unless one is in flight; when one is, `rerunIfBusy` remembers that another is wanted. */
  tryEnter(rerunIfBusy = false): boolean {
    if (this.busy) {
      if (rerunIfBusy) this.rerun = true;
      return false;
    }
    this.busy = true;
    return true;
  }

  /** Ends the run that was started with `tryEnter`. */
  leave(): void {
    this.busy = false;
  }

  /** Whether another run was asked for while the last one was in flight; asking clears it. */
  takeRerun(): boolean {
    const wanted = this.rerun;
    this.rerun = false;
    return wanted;
  }
}
