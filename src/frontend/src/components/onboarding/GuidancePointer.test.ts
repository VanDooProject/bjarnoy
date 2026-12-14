// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import GuidancePointer from './GuidancePointer.vue';
import { introMounted } from '../../intro/introSignal';

describe('GuidancePointer', () => {
  it('renders the given label and applies the rotation angle', () => {
    const wrapper = mount(GuidancePointer, {
      props: {
        coord: { q: 1, r: 0 },
        renderer: { hexCenterScreen: vi.fn(() => ({ x: 5, y: 5 })) },
        label: 'Click this plot',
        angle: 52,
      },
    });
    expect(wrapper.text()).toContain('Click this plot');
    expect(wrapper.get('.anchor').attributes('style')).toContain('--rotate: 52deg');
    wrapper.unmount();
  });

  it('defaults the label chip to the left side', () => {
    const wrapper = mount(GuidancePointer, {
      props: { coord: { q: 0, r: 0 }, renderer: null, label: 'Now build here' },
    });
    expect(wrapper.get('.chip').classes()).toContain('left');
    wrapper.unmount();
  });

  it('does not throw when mounted with no renderer yet (async canvas mount)', () => {
    expect(() =>
      mount(GuidancePointer, { props: { coord: { q: 0, r: 0 }, renderer: undefined, label: 'x' } }).unmount(),
    ).not.toThrow();
  });

  // Frame 3: aimed at a fixed ring-bubble screen spot instead of a hex.
  it('anchors to a fixed screen point when given one instead of a hex', async () => {
    const wrapper = mount(GuidancePointer, {
      props: { screen: { x: 123, y: 456 }, label: 'This one fits Grassland' },
    });
    // The write is a watchEffect keyed off the template ref becoming
    // available, which (unlike a plain prop change) flushes on the next
    // tick rather than synchronously within mount().
    await wrapper.vm.$nextTick();
    const style = wrapper.get('.anchor').attributes('style') ?? '';
    expect(style).toContain('--anchor-x: 123px');
    expect(style).toContain('--anchor-y: 456px');
    wrapper.unmount();
  });

  it('plays one poke each time nudge changes', async () => {
    vi.useFakeTimers();
    const wrapper = mount(GuidancePointer, {
      props: { coord: { q: 0, r: 0 }, renderer: null, label: 'x', nudge: 0 },
    });
    const poke = () => wrapper.get('[data-testid="guidance-poke"]');
    expect(poke().classes()).not.toContain('poking');
    await wrapper.setProps({ nudge: 1 });
    vi.advanceTimersToNextFrame();
    await wrapper.vm.$nextTick();
    expect(poke().classes()).toContain('poking');
    await poke().trigger('animationend');
    expect(poke().classes()).not.toContain('poking');
    wrapper.unmount();
    vi.useRealTimers();
  });

  it('measures nothing while the landing intro covers the page, and places the chip once it is gone', () => {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb));
    vi.stubGlobal('cancelAnimationFrame', () => {});
    const width = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(80);
    const height = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(20);
    const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect');
    // Runs every callback queued for the next frame (the placement loop and any other rAF the component asked for).
    const runFrame = () => frames.splice(0).forEach((cb) => cb(0));
    introMounted.value = true;
    const wrapper = mount(GuidancePointer, { props: { screen: { x: 300, y: 300 }, label: 'x' } });

    runFrame();
    expect(rect).not.toHaveBeenCalled();
    expect((wrapper.get('.chip').element as HTMLElement).style.left).toBe('');

    introMounted.value = false;
    runFrame();
    expect(rect).toHaveBeenCalled();
    expect((wrapper.get('.chip').element as HTMLElement).style.left).not.toBe('');

    wrapper.unmount();
    width.mockRestore();
    height.mockRestore();
    rect.mockRestore();
    vi.unstubAllGlobals();
  });
});
