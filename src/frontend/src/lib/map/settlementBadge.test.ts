import { describe, expect, it, vi } from 'vitest';
import { BadgeSuffixCache, settlementBadgeSuffix, type BadgeSuffixText } from './settlementBadge';

const text: BadgeSuffixText = {
  you: 'you',
  beachCamp: 'Beach camp',
  level: (level) => `Lv ${level}`,
  join: (who, kind) => `${who} · ${kind}`,
};

describe('settlementBadgeSuffix', () => {
  it('shows "you" and the Longhouse level for the player\'s own settlement', () => {
    expect(settlementBadgeSuffix({ level: 4, ownerName: 'Jarl-1234' }, true, false, text)).toBe('you · Lv 4');
  });

  it('shows the owner\'s name instead of "you" for a rival', () => {
    expect(settlementBadgeSuffix({ level: 4, ownerName: 'Jarl-f0da' }, false, false, text)).toBe('Jarl-f0da · Lv 4');
  });

  it('names a beach camp instead of giving it a level, for both', () => {
    expect(settlementBadgeSuffix({ level: 0, ownerName: 'Jarl-1234' }, true, true, text)).toBe('you · Beach camp');
    expect(settlementBadgeSuffix({ level: 0, ownerName: 'Jarl-f0da' }, false, true, text)).toBe('Jarl-f0da · Beach camp');
  });

  it('uses the given localized pieces', () => {
    const de: BadgeSuffixText = { ...text, you: 'du', beachCamp: 'Strandlager' };
    expect(settlementBadgeSuffix({ level: 0, ownerName: 'x' }, true, true, de)).toBe('du · Strandlager');
  });
});

describe('BadgeSuffixCache', () => {
  const hut = { id: 's1', level: 4, ownerName: 'Jarl-1234' };

  it('builds a text once, and again when something it shows changed', () => {
    const cache = new BadgeSuffixCache();
    const texts = vi.fn(() => text);
    for (let i = 0; i < 5; i++) expect(cache.get(hut, false, false, 'en', texts)).toBe('Jarl-1234 · Lv 4');
    expect(texts).toHaveBeenCalledTimes(1);
    expect(cache.get({ ...hut, level: 5 }, false, false, 'en', texts)).toBe('Jarl-1234 · Lv 5');
    expect(cache.get({ ...hut, level: 5, ownerName: 'Ketil' }, false, false, 'en', texts)).toBe('Ketil · Lv 5');
    expect(cache.get(hut, true, false, 'en', texts)).toBe('you · Lv 4');
    expect(cache.get(hut, true, true, 'en', texts)).toBe('you · Beach camp');
    expect(texts).toHaveBeenCalledTimes(5);
  });

  it('follows the language', () => {
    const cache = new BadgeSuffixCache();
    cache.get(hut, true, false, 'en', () => text);
    expect(cache.get(hut, true, false, 'de', () => ({ ...text, you: 'du', level: (n) => `Stufe ${n}` }))).toBe('du · Stufe 4');
  });
});
