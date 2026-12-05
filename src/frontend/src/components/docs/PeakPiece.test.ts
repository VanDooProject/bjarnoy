// @vitest-environment jsdom
//
// PeakPiece draws a peak piece from its atlas parts, or a placeholder with the field count while the atlas has none. Every piece is
// drawn at one scale, so its box grows with its footprint: two fields side by side are wider than one.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import PeakPiece from './PeakPiece.vue';
import { createTestI18n } from '../../test/i18n';
import enDocs from '../../i18n/locales/en/docs.json';
import type { AtlasFrameRect } from '../../lib/map/atlas';
import type { PeakPart } from '../../lib/docs/peak/peakArt';

const parts = vi.hoisted(() => ({ value: undefined as PeakPart[] | undefined }));
vi.mock('../../lib/docs/peak/peakArt', async (importActual) => ({
  ...(await importActual<typeof import('../../lib/docs/peak/peakArt')>()),
  peakPieceParts: () => parts.value,
}));

function rect(tag: string, sourceH: number, h: number): AtlasFrameRect {
  return {
    webpUrl: tag,
    frame: { x: 0, y: 0, w: 200, h },
    pageSize: { w: 1000, h: 1000 },
    sourceSize: { w: 200, h: sourceH },
    spriteSourceSize: { x: 0, y: sourceH - h, w: 200, h },
  };
}
const base = rect('base', 300, 160);
const part = (q: number, r: number): PeakPart => ({ hex: { q, r }, top: rect(`top${q}${r}`, 400, 260), base });

function mountPiece(name = 'peaks_knoll') {
  return mount(PeakPiece, {
    props: { name, orientation: 'SE' },
    global: { plugins: [createTestI18n({ docs: enDocs })] },
  });
}

describe('PeakPiece', () => {
  afterEach(() => {
    parts.value = undefined;
  });

  it('shows the placeholder with the field count while the atlas has no parts', () => {
    const wrapper = mountPiece('peaks_massif7');
    expect(wrapper.get('[data-testid=peak-art-pending]').text()).toContain('7 fields');
    expect(wrapper.findAll('.sprite')).toHaveLength(0);
  });

  it('draws every base, then every top', () => {
    parts.value = [part(0, 0), part(1, 0)];
    const wrapper = mountPiece();
    expect(wrapper.find('[data-testid=peak-art-pending]').exists()).toBe(false);
    const urls = wrapper.findAll('.sprite').map((s) => s.attributes('style') ?? '');
    expect(urls).toHaveLength(4);
    expect(urls.slice(0, 2).every((style) => style.includes('base'))).toBe(true);
    expect(urls.slice(2).every((style) => style.includes('top'))).toBe(true);
  });

  it('sizes the box by the footprint at one scale: a pair is wider than a single field', () => {
    parts.value = [part(0, 0)];
    const single = parseFloat((mountPiece().get('.peak-piece').element as HTMLElement).style.width);
    parts.value = [part(0, 0), part(1, 0)];
    const pair = parseFloat((mountPiece().get('.peak-piece').element as HTMLElement).style.width);
    expect(single).toBeGreaterThan(0);
    expect(pair).toBeGreaterThan(single);
  });
});
