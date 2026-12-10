// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createStoredFlag } from './storedFlag';

describe('createStoredFlag', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('starts from the stored value', () => {
    localStorage.setItem('flag.test', '1');
    expect(createStoredFlag('flag.test').enabled.value).toBe(true);
    expect(createStoredFlag('flag.other').enabled.value).toBe(false);
  });

  it('writes 1 when on and removes the key when off', () => {
    const flag = createStoredFlag('flag.test');
    flag.setEnabled(true);
    expect(localStorage.getItem('flag.test')).toBe('1');
    flag.setEnabled(false);
    expect(localStorage.getItem('flag.test')).toBeNull();
  });

  it('still works for the page view when storage throws', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    const flag = createStoredFlag('flag.test');
    expect(flag.enabled.value).toBe(false);
    flag.setEnabled(true);
    expect(flag.enabled.value).toBe(true);
  });
});
