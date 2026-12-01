<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import { useDocsWideTables } from '../../composables/useDocsWideTables';

// The one wrapper for a table on a docs page (default slot: the `<table>`).
// - Scrolls sideways when the table is wider than its column. The first column (the row's name) stays put
//   (sticky, only while the table actually scrolls), gets a shadow on its right edge while the table is scrolled, and the right edge fades while more
//   is hidden there.
// - On a wide screen a table that does not fit the reading column offers a "Widen tables" button above it. It
//   is one choice for every docs table (useDocsWideTables), so all tables of the page widen together; the text
//   column stays as it is. Below 1024px, or when the table fits, there is no button and no widening.
const wideSetting = useDocsWideTables();

const root = ref<HTMLElement | null>(null);
const scroller = ref<HTMLElement | null>(null);

const WIDE_QUERY = '(min-width: 1024px)';
const wideScreen = ref(false);
const overflowing = ref(false);
const scrolled = ref(false);
const moreRight = ref(false);
const scrollable = ref(false);

const showToggle = computed(() => wideScreen.value && overflowing.value);
const widened = computed(() => showToggle.value && wideSetting.enabled.value);

// The table's natural width (as narrow as its content lets it get), independent of how wide its box is now.
function naturalWidth(table: HTMLElement): number {
  const previous = table.style.width;
  table.style.width = 'min-content';
  const width = table.offsetWidth;
  table.style.width = previous;
  return width;
}

function updateScrollState(): void {
  const el = scroller.value;
  if (!el) return;
  scrollable.value = el.scrollWidth > el.clientWidth + 1;
  scrolled.value = el.scrollLeft > 0;
  moreRight.value = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
}

function measure(): void {
  const table = scroller.value?.querySelector('table');
  const column = root.value;
  if (table && column) overflowing.value = naturalWidth(table) > column.clientWidth + 1;
  updateScrollState();
}

let media: MediaQueryList | null = null;
function onMediaChange(): void {
  wideScreen.value = !!media?.matches;
  void nextTick(measure);
}

let observer: ResizeObserver | null = null;
onMounted(() => {
  if (typeof window.matchMedia === 'function') {
    media = window.matchMedia(WIDE_QUERY);
    media.addEventListener('change', onMediaChange);
    wideScreen.value = media.matches;
  }
  if (typeof ResizeObserver !== 'undefined') {
    observer = new ResizeObserver(measure);
    if (root.value) observer.observe(root.value);
    if (scroller.value) observer.observe(scroller.value);
    const table = scroller.value?.querySelector('table');
    if (table) observer.observe(table);
  }
  measure();
});
onBeforeUnmount(() => {
  observer?.disconnect();
  observer = null;
  media?.removeEventListener('change', onMediaChange);
  media = null;
});

function toggle(): void {
  wideSetting.setEnabled(!wideSetting.enabled.value);
  void nextTick(measure);
}
</script>

<template>
  <div ref="root" class="docs-table">
    <div v-if="showToggle" class="bar">
      <button
        type="button"
        class="widen"
        data-testid="docs-wide-tables-toggle"
        :aria-pressed="widened"
        @click="toggle"
      >
        <svg class="icon" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
          <g fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
            <path v-if="!widened" d="M1.5 8h13M4.5 5 1.5 8l3 3M11.5 5l3 3-3 3" />
            <path v-else d="M5.5 8h5M8 8H1.5M14.5 8H8M3.5 5.5 6 8l-2.5 2.5M12.5 5.5 10 8l2.5 2.5" />
          </g>
        </svg>
        {{ widened ? $t('docs.wideTables.narrow') : $t('docs.wideTables.widen') }}
      </button>
    </div>
    <div
      ref="scroller"
      class="scroll"
      :class="{ wide: widened, scrollable, scrolled, more: moreRight }"
      data-testid="docs-table-scroll"
      @scroll.passive="updateScrollState"
    >
      <slot />
    </div>
  </div>
</template>

<style scoped>
.docs-table {
  margin: 0 0 12px;
}
.bar {
  display: flex;
  justify-content: flex-end;
  margin-bottom: 6px;
}
.widen {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 12px;
  font: inherit;
  font-size: 12px;
  color: var(--muted);
  background: transparent;
  border: 1px solid var(--panel-border);
  border-radius: 999px;
  cursor: pointer;
}
.widen:hover {
  color: var(--text);
}
.scroll {
  overflow-x: auto;
}
/* Breaks out of the reading column, centred on its axis. */
.scroll.wide {
  --wide-width: min(1120px, calc(100vw - 56px));
  width: var(--wide-width);
  margin-inline: calc((100% - var(--wide-width)) / 2);
}
.scroll.more {
  -webkit-mask-image: linear-gradient(90deg, #000 calc(100% - 48px), transparent);
  mask-image: linear-gradient(90deg, #000 calc(100% - 48px), transparent);
}
/* The name column stays in view while the rest scrolls (only then: a table that fits keeps its rows' own
   backgrounds, e.g. a highlighted row). */
.scroll.scrollable :deep(tr > :first-child) {
  position: sticky;
  left: 0;
  z-index: 1;
  background: var(--shell);
}
.scroll.scrolled :deep(tr > :first-child) {
  box-shadow: 8px 0 8px -8px rgba(0, 0, 0, 0.9);
}
</style>
