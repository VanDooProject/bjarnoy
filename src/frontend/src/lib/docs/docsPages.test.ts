// @vitest-environment jsdom
//
// The shared docs page list: every docs route is in it exactly once, the related lists point at real, other pages,
// and every title, description and reason resolves in both languages.
import { describe, expect, it } from 'vitest';
import { router } from '../../router';
import enDocs from '../../i18n/locales/en/docs.json';
import deDocs from '../../i18n/locales/de/docs.json';
import {
  DOCS_GROUPS,
  DOCS_PAGES,
  docsGroupOf,
  docsNeighbours,
  docsPageById,
  docsPageByPath,
  docsStillFrameName,
  visibleDocsGroups,
} from './docsPages';

function lookup(tree: unknown, key: string): unknown {
  return key
    .replace(/^docs\./, '')
    .split('.')
    .reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], tree);
}

describe('docsPages', () => {
  it('lists every docs route exactly once, and nothing else (parameterised detail pages like /docs/units/:type are not hub pages)', () => {
    const routes = router
      .getRoutes()
      .map((r) => r.path)
      .filter((p) => p.startsWith('/docs/') && p !== '/docs/saga/replay' && !p.includes('/:'))
      .sort();
    expect(DOCS_PAGES.map((p) => p.to).sort()).toEqual(routes);
    expect(new Set(DOCS_PAGES.map((p) => p.id)).size).toBe(DOCS_PAGES.length);
    expect(new Set(DOCS_PAGES.map((p) => p.to)).size).toBe(DOCS_PAGES.length);
  });

  it('keeps the hub order: story, island, building, move, beyond, account', () => {
    expect(DOCS_GROUPS.map((g) => g.id)).toEqual(['story', 'island', 'building', 'move', 'beyond', 'account']);
    expect(DOCS_PAGES.map((p) => p.id)).toEqual([
      'saga', 'tiles', 'peakMountains', 'bogLands', 'techTree', 'production', 'shrines', 'walls', 'realm', 'training', 'units', 'founding', 'beachCamp', 'landMovement', 'ships', 'wildlifeCamps', 'wastedLands', 'frozenLands', 'premium',
    ]);
  });

  it('points every related entry at another listed page, at most three, without repeats', () => {
    for (const page of DOCS_PAGES) {
      expect(page.related.length, page.id).toBeGreaterThan(0);
      expect(page.related.length, page.id).toBeLessThanOrEqual(3);
      const targets = page.related.map((r) => r.page);
      expect(new Set(targets).size, page.id).toBe(targets.length);
      for (const r of page.related) {
        expect(DOCS_PAGES.some((p) => p.id === r.page), `${page.id} -> ${r.page}`).toBe(true);
        expect(r.page, page.id).not.toBe(page.id);
      }
    }
  });

  it('has an English and a German text for every title, description and reason', () => {
    for (const tree of [enDocs, deDocs]) {
      for (const g of DOCS_GROUPS) {
        expect(typeof lookup(tree, g.titleKey), g.titleKey).toBe('string');
        expect(typeof lookup(tree, g.descriptionKey), g.descriptionKey).toBe('string');
      }
      for (const p of DOCS_PAGES) {
        expect(typeof lookup(tree, p.titleKey), p.titleKey).toBe('string');
        expect(typeof lookup(tree, p.descriptionKey), p.descriptionKey).toBe('string');
        for (const r of p.related) expect(typeof lookup(tree, r.reasonKey), r.reasonKey).toBe('string');
      }
    }
  });

  it('has a header art mode per page: icon for single-family pages, backdrop for the rest', () => {
    const modes = Object.fromEntries(DOCS_PAGES.map((p) => [p.id, p.headerArt]));
    expect(modes).toEqual({
      saga: 'backdrop', tiles: 'icon', peakMountains: 'icon', bogLands: 'icon', walls: 'icon', shrines: 'icon', production: 'icon', wildlifeCamps: 'icon',
      techTree: 'backdrop', training: 'backdrop', units: 'backdrop', founding: 'backdrop', beachCamp: 'backdrop', realm: 'backdrop', landMovement: 'backdrop', ships: 'backdrop', wastedLands: 'backdrop', frozenLands: 'icon', premium: 'backdrop',
    });
  });

  it('finds pages by path and group, and walks previous/next across groups', () => {
    expect(docsPageByPath('/docs/shrines')?.id).toBe('shrines');
    expect(docsPageByPath('/docs')).toBeUndefined();
    expect(docsGroupOf('shrines').id).toBe('building');
    expect(docsNeighbours('shrines')).toMatchObject({ previous: { id: 'production' }, next: { id: 'walls' } });
    expect(docsNeighbours('walls').next?.id).toBe('realm');
    expect(docsNeighbours('realm')).toMatchObject({ previous: { id: 'walls' }, next: { id: 'training' } });
    expect(docsNeighbours('training')).toMatchObject({ previous: { id: 'realm' }, next: { id: 'units' } });
    expect(docsNeighbours('units')).toMatchObject({ previous: { id: 'training' }, next: { id: 'founding' } });
    expect(docsNeighbours('founding').next?.id).toBe('beachCamp');
    expect(docsNeighbours('beachCamp')).toMatchObject({ previous: { id: 'founding' }, next: { id: 'landMovement' } });
    expect(docsNeighbours('saga').previous).toBeUndefined();
    expect(docsNeighbours('saga').next?.id).toBe('tiles');
    expect(docsNeighbours('tiles')).toMatchObject({ previous: { id: 'saga' }, next: { id: 'peakMountains' } });
    expect(docsNeighbours('wastedLands').next?.id).toBe('premium');
    expect(docsNeighbours('wastedLands', true).next?.id).toBe('frozenLands');
    expect(docsNeighbours('frozenLands', true)).toMatchObject({ previous: { id: 'wastedLands' }, next: { id: 'premium' } });
    expect(docsNeighbours('premium')).toMatchObject({ previous: { id: 'wastedLands' }, next: undefined });
    expect(docsPageById('ships').to).toBe('/docs/ships');
  });

  it('leaves the admin-only pages out for everyone else, and its route is admin-guarded', () => {
    const adminOnly = DOCS_PAGES.filter((p) => p.adminOnly);
    expect(adminOnly.map((p) => p.id)).toEqual(['frozenLands']);
    expect(visibleDocsGroups(false).flatMap((g) => g.pages).map((p) => p.id)).not.toContain('frozenLands');
    expect(visibleDocsGroups(true).flatMap((g) => g.pages).map((p) => p.id)).toContain('frozenLands');
    for (const p of adminOnly) {
      expect(router.getRoutes().find((r) => r.path === p.to)?.meta.requiresAdmin, p.id).toBe(true);
    }
    // No player-visible page points at an admin-only one.
    for (const p of DOCS_PAGES.filter((x) => !x.adminOnly)) {
      for (const r of p.related) expect(docsPageById(r.page).adminOnly, `${p.id} -> ${r.page}`).toBeFalsy();
    }
  });

  it('resolves animated art to its still showcase frame', () => {
    expect(docsStillFrameName('anim:reindeerherder:3')).toBe('reindeerherder_SE_level003');
    expect(docsStillFrameName('camp:boarwallow')).toBe('boarwallow_SE_level000');
    expect(docsStillFrameName('torshrine_SE_level003')).toBe('torshrine_SE_level003');
  });
});
