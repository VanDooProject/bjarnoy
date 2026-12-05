import { computed, onBeforeUnmount, ref, useTemplateRef, watch, type Ref } from 'vue';
import type { ContainBounds } from '../lib/docs/containBounds';
import type { SpriteGeom } from '../lib/docs/wastedIsland';

/**
 * The contain-fit of a sprite composite (a giant, a multi-hex piece) into its container, shared by every docs component that draws one:
 * give the container the template ref `containRoot` (it is observed for its size), put `worldStyle` on the child that holds the sprites, and position each
 * sprite with `positionStyle(box)`. The composite scales down or up so that both of its dimensions fit the container.
 */
export function useContainFit(bounds: Ref<ContainBounds>) {
  const rootEl = useTemplateRef<HTMLElement>('containRoot');
  const containerSize = ref({ w: 0, h: 0 });
  let resizeObserver: ResizeObserver | null = null;

  // Watched, not read once on mount: a component that swaps its container (a placeholder replaced by the art) gets the new one observed.
  watch(
    rootEl,
    (el) => {
      resizeObserver?.disconnect();
      resizeObserver = null;
      if (!el || typeof ResizeObserver === 'undefined') return;
      resizeObserver = new ResizeObserver((entries) => {
        const entry = entries[0];
        if (entry) containerSize.value = { w: entry.contentRect.width, h: entry.contentRect.height };
      });
      resizeObserver.observe(el);
      containerSize.value = { w: el.clientWidth, h: el.clientHeight };
    },
    { flush: 'post' },
  );
  onBeforeUnmount(() => resizeObserver?.disconnect());

  const scale = computed(() => {
    const { w, h } = containerSize.value;
    const b = bounds.value;
    if (!w || !h || !b.width || !b.height) return 1;
    return Math.min(w / b.width, h / b.height);
  });

  const worldStyle = computed(() => ({
    width: `${bounds.value.width}px`,
    height: `${bounds.value.height}px`,
    transform: `translate(-50%, -50%) scale(${scale.value})`,
  }));

  function positionStyle(box: SpriteGeom): { left: string; top: string; width: string; height: string } {
    const b = bounds.value;
    return {
      left: `${box.left - b.minX}px`,
      top: `${box.top - b.minY}px`,
      width: `${box.width}px`,
      height: `${box.height}px`,
    };
  }

  return { scale, worldStyle, positionStyle };
}
