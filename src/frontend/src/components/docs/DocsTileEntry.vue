<script setup lang="ts">
// One entry of a docs list, laid out like docs/tiles: a thumbnail beside the
// name and text, the pickers (`DocsPicker`s) underneath.
//
// - `thumb` slot: the picture, which the component sets on the floating shadow.
// - default slot: the paragraphs under the name.
// - `pickers` slot: the rows of pills under the header.
// `thumbSize="large"` for a picture that needs more room than a tile (a multi-hex mountain piece); on a phone the header then stacks
// (picture on top, text below) so the text keeps its full width.
withDefaults(defineProps<{ id: string; title: string; level?: 2 | 3 | 4; thumbSize?: 'default' | 'large' }>(), {
  level: 2,
  thumbSize: 'default',
});
</script>

<template>
  <section :id="id" class="tile">
    <div class="tile-header" :class="{ large: thumbSize === 'large' }">
      <div class="thumb floating-art">
        <span class="floating-art-shadow" aria-hidden="true" />
        <slot name="thumb" />
      </div>
      <div class="tile-intro">
        <component :is="`h${level}`">{{ title }}</component>
        <slot />
      </div>
    </div>
    <slot name="pickers" />
  </section>
</template>

<style scoped>
.tile {
  margin-top: var(--docs-entry-gap, 28px);
  scroll-margin-top: 84px;
}
.tile-header {
  display: flex;
  align-items: center;
  gap: 16px;
}
.thumb {
  display: flex;
  align-items: flex-end;
  justify-content: center;
  flex: none;
  width: 96px;
  height: 144px;
}
.tile-header.large .thumb {
  width: auto;
  height: auto;
  min-width: 96px;
  min-height: 96px;
  max-width: 100%;
}
@media (max-width: 560px) {
  .tile-header.large {
    flex-direction: column;
    align-items: stretch;
  }
  .tile-header.large .thumb {
    align-self: flex-start;
  }
}
/* A flex item: without this a wide child (an admin table) widens the entry past the page instead of scrolling in its own box. */
.tile-intro {
  min-width: 0;
}
.tile-intro h2,
.tile-intro h3,
.tile-intro h4 {
  margin: 0 0 4px;
}
/* Paragraphs the page puts in the default slot. */
.tile-intro :slotted(p) {
  color: var(--muted);
  font-size: 13px;
  line-height: 1.5;
  margin: 0 0 4px;
  max-width: 60ch;
}
</style>
