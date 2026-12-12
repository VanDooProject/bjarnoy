<script setup lang="ts">
import { computed, onMounted } from 'vue';
import { useI18n } from 'vue-i18n';
import type { MessageSchema } from '../i18n/schema';
import DocsPageLayout from '../components/docs/DocsPageLayout.vue';
import DocsPageLink from '../components/docs/DocsPageLink.vue';
import DocsToc from '../components/docs/DocsToc.vue';
import DocsAdminNote from '../components/docs/DocsAdminNote.vue';
import PremiumCompare from '../components/docs/PremiumCompare.vue';
import PremiumRingCard from '../components/docs/premium/PremiumRingCard.vue';
import PremiumBuildingBox from '../components/docs/premium/PremiumBuildingBox.vue';
import PremiumArmyDetail from '../components/docs/premium/PremiumArmyDetail.vue';
import PremiumRealmPicker from '../components/docs/premium/PremiumRealmPicker.vue';
import PremiumLeaderboardWeek from '../components/docs/premium/PremiumLeaderboardWeek.vue';
import PremiumWorldMap from '../components/docs/premium/PremiumWorldMap.vue';
import PremiumUpgradeScene from '../components/docs/premium/PremiumUpgradeScene.vue';
import PremiumBuildScene from '../components/docs/premium/PremiumBuildScene.vue';
import PremiumWallScene from '../components/docs/premium/PremiumWallScene.vue';
import QuestReward from '../components/onboarding/QuestReward.vue';
import BattleReportCard from '../components/battle/BattleReportCard.vue';
import TrainingSplitPicker from '../components/hud/TrainingSplitPicker.vue';
import { useBuildingCatalogueStore } from '../stores/buildingCatalogue';
import {
  ARMY_WAYPOINTS,
  BUILD_QUEUE_MIN_WAITING,
  LEADERBOARD_HISTORY_WEEKS,
  REGISTER_PREMIUM_DAYS,
  demoBattleReport,
  demoRegisterQuest,
} from '../lib/docs/premiumDocs';

// The Premium page: what Premium adds, one section per feature. Each is shown with the game's own components fed with demo
// data (they are inert, see PremiumCompare), free beside Premium where both states exist. The numbers come from the
// frontend's own constants (lib/docs/premiumDocs.ts, lib/units/armyDispatch.ts) and the building catalogue.

const { t } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });
const buildings = useBuildingCatalogueStore();
onMounted(() => {
  void buildings.load();
});

const loaded = computed(() => !!buildings.byType.lumberjack?.length);
// The Lumberjack's level 4 upgrade: the one the ring card and the building box illustrate.
const upgrade = computed(() => buildings.byType.lumberjack?.find((d) => d.level === 4));
const SIMULATOR_PATH = '/simulator';
const registerQuest = demoRegisterQuest();
const report = demoBattleReport();

const tocLinks = computed(() =>
  ['get', 'queue', 'quick', 'quickBuild', 'army', 'split', 'simulator', 'realms', 'leaderboard', 'camps'].map((id) => ({ href: `#${id}`, label: t(`docs.premium.toc.${id}`) })),
);
</script>

<template>
  <DocsPageLayout class="premium" :title="$t('docs.premium.title')" caption="DOCS · PREMIUM" :intro="$t('docs.premium.intro')">
    <DocsToc :links="tocLinks" />

    <p v-if="buildings.loading" class="muted">{{ $t('docs.status.loading') }}</p>

    <template v-if="loaded && upgrade">
      <section id="get" class="block">
        <h2>{{ $t('docs.premium.get.heading') }}</h2>
        <i18n-t keypath="docs.premium.get.body" tag="p" class="text" scope="global">
          <template #quest><strong>{{ $t('quests.items.register.title') }}</strong></template>
          <template #days>{{ REGISTER_PREMIUM_DAYS }}</template>
        </i18n-t>
        <PremiumCompare>
          <template #premium>
            <div class="quest">
              <span class="quest-title">{{ $t('quests.items.register.title') }}</span>
              <span class="quest-hint">{{ $t('quests.items.register.hint') }}</span>
              <span class="quest-reward"><span class="quest-reward-label">{{ $t('docs.premium.get.reward') }}</span> <QuestReward :quest="registerQuest" /></span>
            </div>
          </template>
        </PremiumCompare>
        <DocsAdminNote>{{ $t('docs.premium.get.techNote') }}</DocsAdminNote>
      </section>

      <section id="queue" class="block">
        <h2>{{ $t('docs.premium.queue.heading') }}</h2>
        <p class="text">{{ $t('docs.premium.queue.body', { min: BUILD_QUEUE_MIN_WAITING }) }}</p>
        <PremiumCompare :free-caption="$t('docs.premium.queue.freeCaption')" :premium-caption="$t('docs.premium.queue.premiumCaption')">
          <template #free><PremiumRingCard :premium="false" scenario="slots" :cost="upgrade.cost" :build-seconds="upgrade.buildSeconds" /></template>
          <template #premium><PremiumRingCard :premium="true" scenario="slots" :cost="upgrade.cost" :build-seconds="upgrade.buildSeconds" /></template>
        </PremiumCompare>
        <p class="text">{{ $t('docs.premium.queue.lapse') }}</p>
      </section>

      <section id="quick" class="block">
        <h2>{{ $t('docs.premium.quick.heading') }}</h2>
        <p class="text">{{ $t('docs.premium.quick.body') }}</p>
        <PremiumCompare :premium-caption="$t('docs.premium.quick.sceneCaption')">
          <template #premium><PremiumUpgradeScene /></template>
        </PremiumCompare>
        <p class="text">{{ $t('docs.premium.quick.free') }}</p>
        <PremiumCompare>
          <template #free>
            <span class="state">{{ $t('docs.premium.quick.shortLabel') }}</span>
            <PremiumBuildingBox :premium="false" state="short" :cost="upgrade.cost" :build-seconds="upgrade.buildSeconds" />
            <span class="state">{{ $t('docs.premium.quick.shiftLabel') }}</span>
            <PremiumBuildingBox :premium="false" state="shift" :cost="upgrade.cost" :build-seconds="upgrade.buildSeconds" />
          </template>
          <template #premium>
            <span class="state">{{ $t('docs.premium.quick.shortLabel') }}</span>
            <PremiumBuildingBox :premium="true" state="short" :cost="upgrade.cost" :build-seconds="upgrade.buildSeconds" />
            <span class="state">{{ $t('docs.premium.quick.shiftLabel') }}</span>
            <PremiumBuildingBox :premium="true" state="shift" :cost="upgrade.cost" :build-seconds="upgrade.buildSeconds" />
          </template>
        </PremiumCompare>
        <p class="text">{{ $t('docs.premium.quick.time') }}</p>
        <PremiumCompare :free-caption="$t('docs.premium.quick.cardFreeCaption')" :premium-caption="$t('docs.premium.quick.cardPremiumCaption')">
          <template #free><PremiumRingCard :premium="false" scenario="short" :cost="upgrade.cost" :build-seconds="upgrade.buildSeconds" /></template>
          <template #premium><PremiumRingCard :premium="true" scenario="short" :cost="upgrade.cost" :build-seconds="upgrade.buildSeconds" /></template>
        </PremiumCompare>
      </section>

      <section id="quickBuild" class="block">
        <h2>{{ $t('docs.premium.quickBuild.heading') }}</h2>
        <p class="text">{{ $t('docs.premium.quickBuild.shift') }}</p>
        <p class="text"><strong>{{ $t('docs.premium.quickBuild.againLabel') }}</strong> {{ $t('docs.premium.quickBuild.again') }}</p>
        <PremiumCompare :premium-caption="$t('docs.premium.quickBuild.againCaption')">
          <template #premium><PremiumBuildScene mode="again" /></template>
        </PremiumCompare>
        <p class="text"><strong>{{ $t('docs.premium.quickBuild.modeLabel') }}</strong> {{ $t('docs.premium.quickBuild.mode') }}</p>
        <PremiumCompare :premium-caption="$t('docs.premium.quickBuild.modeCaption')">
          <template #premium><PremiumBuildScene mode="mode" /></template>
        </PremiumCompare>
        <p class="text"><strong>{{ $t('docs.premium.quickBuild.wallsLabel') }}</strong> {{ $t('docs.premium.quickBuild.walls') }}</p>
        <PremiumCompare :premium-caption="$t('docs.premium.quickBuild.wallsCaption')">
          <template #premium><PremiumWallScene /></template>
        </PremiumCompare>
        <p class="text">{{ $t('docs.premium.quickBuild.refused') }}</p>
        <p class="text">{{ $t('docs.premium.quickBuild.free') }}</p>
      </section>

      <section id="army" class="block">
        <h2>{{ $t('docs.premium.army.heading') }}</h2>
        <p class="text">{{ $t('docs.premium.army.send', ARMY_WAYPOINTS) }}</p>
        <i18n-t keypath="docs.premium.army.followUp" tag="p" class="text" scope="global">
          <template #append><strong>{{ $t('hud.armyPanel.appendGoal') }}</strong></template>
        </i18n-t>
        <PremiumCompare :free-caption="$t('docs.premium.army.freeCaption')" :premium-caption="$t('docs.premium.army.premiumCaption')">
          <template #free><PremiumArmyDetail :premium="false" /></template>
          <template #premium><PremiumArmyDetail :premium="true" /></template>
        </PremiumCompare>
        <DocsAdminNote>{{ $t('docs.premium.army.techNote') }}</DocsAdminNote>
      </section>

      <section id="split" class="block">
        <h2>{{ $t('docs.premium.split.heading') }}</h2>
        <i18n-t keypath="docs.premium.split.body" tag="p" class="text" scope="global">
          <template #fastest><strong>{{ $t('docs.premium.split.fastest') }}</strong></template>
          <template #training><DocsPageLink to="/docs/training">{{ $t('docs.premium.split.trainingLink') }}</DocsPageLink></template>
        </i18n-t>
        <PremiumCompare>
          <template #free><TrainingSplitPicker mode="distribute" split="evenly" :distribute-count="3" :fastest-locked="true" /></template>
          <template #premium><TrainingSplitPicker mode="distribute" split="fastest" :distribute-count="3" :fastest-locked="false" /></template>
        </PremiumCompare>
      </section>

      <section id="simulator" class="block">
        <h2>{{ $t('docs.premium.simulator.heading') }}</h2>
        <i18n-t keypath="docs.premium.simulator.body" tag="p" class="text" scope="global">
          <template #path><code>{{ SIMULATOR_PATH }}</code></template>
        </i18n-t>
        <PremiumCompare :premium-caption="$t('docs.premium.simulator.caption')">
          <template #premium><BattleReportCard :report="report" side="attacker" /></template>
        </PremiumCompare>
      </section>

      <section id="realms" class="block">
        <h2>{{ $t('docs.premium.realms.heading') }}</h2>
        <p class="text">{{ $t('docs.premium.realms.body') }}</p>
        <p class="text">{{ $t('docs.premium.realms.desktop') }}</p>
        <p class="text">{{ $t('docs.premium.realms.phone') }}</p>
        <PremiumCompare stacked>
          <template #free><PremiumRealmPicker :premium="false" /></template>
          <template #premium><PremiumRealmPicker :premium="true" /></template>
        </PremiumCompare>
      </section>

      <section id="leaderboard" class="block">
        <h2>{{ $t('docs.premium.leaderboard.heading') }}</h2>
        <p class="text">{{ $t('docs.premium.leaderboard.body', { weeks: LEADERBOARD_HISTORY_WEEKS }) }}</p>
        <PremiumCompare>
          <template #free><PremiumLeaderboardWeek :premium="false" /></template>
          <template #premium><PremiumLeaderboardWeek :premium="true" /></template>
        </PremiumCompare>
      </section>

      <section id="camps" class="block">
        <h2>{{ $t('docs.premium.camps.heading') }}</h2>
        <i18n-t keypath="docs.premium.camps.body" tag="p" class="text" scope="global">
          <template #link><DocsPageLink to="/docs/wildlife-camps">{{ $t('docs.premium.camps.link') }}</DocsPageLink></template>
        </i18n-t>
        <PremiumCompare :free-caption="$t('docs.premium.camps.freeCaption')" :premium-caption="$t('docs.premium.camps.premiumCaption')">
          <template #free><PremiumWorldMap :camp-markers="false" /></template>
          <template #premium><PremiumWorldMap :camp-markers="true" /></template>
        </PremiumCompare>
        <DocsAdminNote>{{ $t('docs.premium.camps.techNote') }}</DocsAdminNote>
      </section>
    </template>
  </DocsPageLayout>
</template>

<style scoped>
.block {
  margin-top: 32px;
  scroll-margin-top: 84px;
}
.block h2 {
  margin: 0 0 10px;
}
.text {
  margin: 0 0 12px;
  line-height: 1.6;
  color: var(--muted);
}
.muted {
  color: var(--muted);
  line-height: 1.6;
}
.state {
  font-size: 11px;
  color: var(--muted);
}
.quest {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.quest-title {
  font-weight: 600;
  color: var(--text);
}
.quest-hint {
  font-size: 12px;
  line-height: 1.45;
  color: var(--muted);
}
.quest-reward {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 4px;
  font-size: 12px;
  color: var(--muted);
}
</style>
