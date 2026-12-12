// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { usePreviewPoll } from './usePreviewPoll';

/** A refresh that stays in flight until the test releases it, and records what it did after its answer arrived. */
function gatedRefresh() {
  const answered: string[] = [];
  let release!: () => void;
  let fail!: (err: Error) => void;
  let calls = 0;
  const refresh = vi.fn(async () => {
    calls++;
    const call = calls;
    await new Promise<void>((resolve, reject) => {
      release = resolve;
      fail = reject;
    });
    answered.push(`answer ${call}`);
  });
  return { refresh, answered, release: () => release(), fail: (err: Error) => fail(err) };
}

describe('usePreviewPoll', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  // The aspire-e2e flake in FoundingSettlementPersistenceTests: a tick sent just before the founding click answered
  // after founding had cleared the plot suggestion and put the preview back over the new settlement.
  it('stopAndSettle waits for a refresh already in flight before it resolves', async () => {
    const gate = gatedRefresh();
    const poll = usePreviewPoll(gate.refresh, 1000);
    poll.start();
    vi.advanceTimersByTime(1000);
    expect(gate.refresh).toHaveBeenCalledTimes(1);

    let settled = false;
    const settling = poll.stopAndSettle().then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);

    gate.release();
    await settling;
    // The answer landed before the caller went on, not after it.
    expect(gate.answered).toEqual(['answer 1']);
    expect(settled).toBe(true);
  });

  it('starts no further refresh once stopped', async () => {
    const gate = gatedRefresh();
    const poll = usePreviewPoll(gate.refresh, 1000);
    poll.start();
    vi.advanceTimersByTime(1000);
    gate.release();
    await poll.stopAndSettle();

    vi.advanceTimersByTime(5000);
    expect(gate.refresh).toHaveBeenCalledTimes(1);
  });

  it('settles on a failed refresh without throwing it at the caller', async () => {
    const gate = gatedRefresh();
    const poll = usePreviewPoll(gate.refresh, 1000);
    const failing = poll.refresh();
    const settling = poll.stopAndSettle();
    gate.fail(new Error('network down'));

    await expect(settling).resolves.toBeUndefined();
    await expect(failing).rejects.toThrow('network down');
  });

  it('runs one refresh at a time: a tick while one is in flight joins it', async () => {
    const gate = gatedRefresh();
    const poll = usePreviewPoll(gate.refresh, 1000);
    poll.start();
    vi.advanceTimersByTime(3000);
    expect(gate.refresh).toHaveBeenCalledTimes(1);

    gate.release();
    await poll.stopAndSettle();
  });

  it('skips ticks while the tab is hidden', () => {
    const gate = gatedRefresh();
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    const poll = usePreviewPoll(gate.refresh, 1000);
    poll.start();
    vi.advanceTimersByTime(3000);
    expect(gate.refresh).not.toHaveBeenCalled();
    poll.stop();
  });
});
