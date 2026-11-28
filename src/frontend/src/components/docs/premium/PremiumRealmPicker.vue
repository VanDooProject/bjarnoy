<script setup lang="ts">
// The realm picker's own panel (desktop) or sheet content (phone) fed with demo realms: the plain island list for a free
// account, the extended view (detail pane, gold dot for an empty build queue, cards on the phone) for a premium one. Both
// components take plain props, so nothing here touches the stores.
import { useMediaQuery } from '../../../composables/useMediaQuery';
import { demoRealmPicker } from '../../../lib/docs/premiumDocs';
import RealmPickerPanel from '../../hud/RealmPickerPanel.vue';
import RealmPickerSheet from '../../hud/RealmPickerSheet.vue';

defineProps<{ premium: boolean }>();

const picker = demoRealmPicker();
const phone = useMediaQuery('(max-width: 720px)');
const noop = () => {};
</script>

<template>
  <component
    :is="phone ? RealmPickerSheet : RealmPickerPanel"
    class="picker"
    :islands="picker.islands"
    :extended="premium"
    :statuses="picker.statuses"
    :longhouses="picker.longhouses"
    :busy="false"
    @pick="noop"
    @centre="noop"
    @rename="noop"
  />
</template>

<style scoped>
.picker {
  width: 100%;
}
</style>
