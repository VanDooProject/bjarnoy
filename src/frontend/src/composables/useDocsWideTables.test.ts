// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { useDocsWideTables } from './useDocsWideTables';

describe('useDocsWideTables', () => {
  beforeEach(() => {
    useDocsWideTables().setEnabled(false);
    localStorage.clear();
  });

  it('is open to every player and shares one state between callers', () => {
    useDocsWideTables().setEnabled(true);
    expect(useDocsWideTables().enabled.value).toBe(true);
  });

  it('persists under docs.wideTables', () => {
    useDocsWideTables().setEnabled(true);
    expect(localStorage.getItem('docs.wideTables')).toBe('1');
    useDocsWideTables().setEnabled(false);
    expect(localStorage.getItem('docs.wideTables')).toBeNull();
  });
});
