<script setup lang="ts">
// One Premium illustration: the game's own component fed with demo data, free on the left and Premium on the right (or just
// the Premium side when there is no free state). Pure illustration, so it is inert (nothing inside can be clicked or tabbed
// to) and hidden from screen readers; the text next to it carries the meaning.
defineProps<{ freeCaption?: string; premiumCaption?: string; /** One column on any width, for an illustration too wide to sit beside another. */ stacked?: boolean }>();
</script>

<template>
  <div class="compare" :class="{ single: !$slots.free || stacked }" data-testid="premium-compare">
    <figure v-if="$slots.free" class="side is-free" data-testid="premium-compare-free">
      <figcaption class="label">{{ $t('docs.premium.compare.free') }}</figcaption>
      <div class="frame" inert aria-hidden="true"><slot name="free" /></div>
      <p v-if="freeCaption" class="caption">{{ freeCaption }}</p>
    </figure>
    <figure class="side is-premium" data-testid="premium-compare-premium">
      <figcaption class="label is-premium">{{ $t('docs.premium.compare.premium') }}</figcaption>
      <div class="frame" inert aria-hidden="true"><slot name="premium" /></div>
      <p v-if="premiumCaption" class="caption">{{ premiumCaption }}</p>
    </figure>
  </div>
</template>

<style scoped>
.compare {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
  margin: 14px 0 14px;
}
.compare.single {
  grid-template-columns: minmax(0, 1fr);
}
.side {
  margin: 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.label {
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--muted);
}
.label.is-premium {
  color: var(--gold);
}
.frame {
  flex: 1;
  min-width: 0;
  padding: 14px;
  border: 1px solid var(--panel-border);
  background: rgba(0, 0, 0, 0.18);
  overflow: hidden;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 12px;
}
.caption {
  margin: 0;
  font-size: 12px;
  line-height: 1.45;
  color: var(--muted);
}
@media (max-width: 720px) {
  .compare {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
