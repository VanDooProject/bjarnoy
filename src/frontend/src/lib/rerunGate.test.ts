import { describe, expect, it } from 'vitest';
import { RerunGate } from './rerunGate';

describe('RerunGate', () => {
  it('lets one run in and turns the others away', () => {
    const gate = new RerunGate();
    expect(gate.tryEnter()).toBe(true);
    expect(gate.tryEnter()).toBe(false);
    gate.leave();
    expect(gate.tryEnter()).toBe(true);
  });

  it('remembers a change that arrived during a run, once', () => {
    const gate = new RerunGate();
    gate.tryEnter();
    gate.tryEnter(true);
    gate.tryEnter(true);
    gate.leave();
    expect(gate.takeRerun()).toBe(true);
    expect(gate.takeRerun()).toBe(false);
  });

  it('does not rerun for a caller that did not ask for it', () => {
    const gate = new RerunGate();
    gate.tryEnter();
    gate.tryEnter();
    gate.leave();
    expect(gate.takeRerun()).toBe(false);
  });
});
