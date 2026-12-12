/**
 * The landing page's pre-founding poll: runs `refresh` every `intervalMs` while the tab is visible, never more than one
 * at a time.
 *
 * A refresh is a network round trip whose answer rewrites the preview. `stopAndSettle` is for a caller about to change
 * what the preview shows (founding): it stops the interval and waits for a refresh already on its way, so that answer
 * cannot land after the change and put the old preview back.
 */
export function usePreviewPoll(refresh: () => Promise<void>, intervalMs: number) {
  let handle: ReturnType<typeof setInterval> | undefined;
  let inFlight: Promise<void> | null = null;

  /** Runs `refresh` now, or joins the one already running. */
  function run(): Promise<void> {
    inFlight ??= refresh().finally(() => {
      inFlight = null;
    });
    return inFlight;
  }

  function stop() {
    if (handle !== undefined) {
      clearInterval(handle);
      handle = undefined;
    }
  }

  function start() {
    stop();
    handle = setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      void run();
    }, intervalMs);
  }

  /** Stops the interval and resolves once a refresh in flight has finished. Its failure is the poll's own to report. */
  async function stopAndSettle() {
    stop();
    await inFlight?.catch(() => undefined);
  }

  return { start, stop, stopAndSettle, refresh: run };
}
