<script setup lang="ts">
import { computed, reactive, ref } from "vue";
import { useI18n } from "vue-i18n";
import type { MessageSchema } from "../i18n/schema";
import DocsPageLayout from "../components/docs/DocsPageLayout.vue";
import AtlasSprite from "../components/AtlasSprite.vue";
import WastedIsland from "../components/docs/WastedIsland.vue";
import UtgardExample from "../components/docs/UtgardExample.vue";
import DocsAdminNote from "../components/docs/DocsAdminNote.vue";
import DocsHistoryNote from "../components/docs/DocsHistoryNote.vue";
import AnimatedGiant from "../components/docs/AnimatedGiant.vue";
import AnimationPausedNote from "../components/docs/AnimationPausedNote.vue";
import { findAtlasFrame, type AtlasFrameRect } from "../lib/map/atlas";
import { giantCameras, giantFamilyHasClip } from "../lib/docs/wastedIsland";
import type { TileOrientation } from "../lib/map/types";
import { campGuardRange } from "../lib/map/campPlacement";
import {
  BEAST_TIERS,
  EndgameCalmHours,
  EndgameTakenGraceHours,
  NaglfarLootPool,
  NaglfarRegrowHours,
  beastStats,
  fullGarrison,
  lootPoolByKind,
} from "../lib/map/campRules";
import { beastName } from "../i18n/catalogueNames";

const { t, locale } = useI18n<{ message: MessageSchema }>({
  useScope: "global",
});

function showcase(name: string): AtlasFrameRect | undefined {
  return findAtlasFrame("showcase", name);
}

// AtlasSprite fills its box's width and keeps its aspect ratio only until
// `max-height` clamps it: in a fixed-height box a frame taller than the box
// is then squeezed vertically but keeps the full width, and reads as
// stretched. Capping the width at what the box height allows keeps it
// contained. `boxHeight` is the box's inner height in px.
const GIANT_BOX_H = 318;
const DEFENCE_BOX_H = 238;
const THUMB_BOX_H = 148;
function fit(
  frame: AtlasFrameRect | undefined,
  boxHeight: number,
): { width: string } | undefined {
  if (!frame) return undefined;
  return {
    width: `min(100%, ${(boxHeight * frame.frame.w) / frame.frame.h}px)`,
  };
}

// --- Giants -------------------------------------------------------------

const utgardCamera = ref<TileOrientation>("SE");
const volcanoCamera = ref<TileOrientation>("SE");
// Only the cameras each giant's art ships (the wasted volcano keeps SW and SE).
const utgardCameras = computed(() =>
  giantCameras("giantutgard", "buildings-static"),
);
const volcanoCameras = computed(() =>
  giantCameras("giantvolcano_wasted", "terrain"),
);

const utgardFrame = computed(() =>
  showcase(`giantutgard_${utgardCamera.value}_level000`),
);
const volcanoFrame = computed(() =>
  showcase(`giantvolcano_wasted_${volcanoCamera.value}_level000`),
);

// A card's animated composite only replaces the static showcase frame when
// its wasted top-part family actually has `buildings-anim` clips for the
// selected camera — today just the volcano (`giantvolcano_wasted`); the
// wasted Utgard ruin (`giantutgard`) has none, so its card stays a plain
// frame. Derived from the atlas itself rather than hardcoded per card, so a
// future art drop picks this up automatically. Loops continuously, the way
// the same clips play on the in-game map.
const utgardHasAnim = computed(() =>
  giantFamilyHasClip("giantutgard", utgardCamera.value),
);
const volcanoHasAnim = computed(() =>
  giantFamilyHasClip("giantvolcano_wasted", volcanoCamera.value),
);

// --- Living/wasted pairs -------------------------------------------------

type SimplePairKind =
  | "grass"
  | "forest"
  | "sand"
  | "mountain"
  | "coast"
  | "sea";

interface PairEntry {
  kind: SimplePairKind;
  livingFamily: string;
  wastedFamily: string;
  /** Living-tile variant suffixes (`''` for the plain look). A pill picks `livingSuffixes[i % length]`, so the living thumbnail changes along with the wasted one even where the two families ship a different number of looks. */
  livingSuffixes?: string[];
  /** Wasted-tile variant suffixes (`''` for the plain look), in pill display order. */
  wastedSuffixes: string[];
  /** Mountain has no `_SE` suffix — its families already carry `_level000`. */
  level000?: boolean;
}

const PAIRS: PairEntry[] = [
  {
    kind: "grass",
    livingFamily: "grasstile",
    livingSuffixes: ["", "_variant000", "_variant001", "_variant002"],
    wastedFamily: "wasteland",
    wastedSuffixes: [
      "",
      "_variant001",
      "_variant002",
      "_variant003",
      "_variant004",
      "_variant005",
    ],
  },
  {
    kind: "forest",
    livingFamily: "foresttile",
    livingSuffixes: ["", "_variant000", "_variant001"],
    wastedFamily: "deadforest",
    wastedSuffixes: ["", "_variant001"],
  },
  {
    kind: "sand",
    livingFamily: "sandtile",
    wastedFamily: "blacksand",
    wastedSuffixes: ["", "_variant001"],
  },
  {
    kind: "mountain",
    livingFamily: "mountaintile",
    wastedFamily: "mountaintile_jagged",
    wastedSuffixes: [""],
    level000: true,
  },
  {
    kind: "coast",
    livingFamily: "coastalwatertile",
    livingSuffixes: ["", "_variant000", "_variant001"],
    wastedFamily: "blacksandcoast",
    wastedSuffixes: ["", "_variant000", "_variant001", "_variant002"],
  },
  {
    kind: "sea",
    livingFamily: "watertile",
    wastedFamily: "taintedwater",
    wastedSuffixes: [""],
  },
];

const variantIndex = reactive<Record<SimplePairKind, number>>({
  grass: 0,
  forest: 0,
  sand: 0,
  mountain: 0,
  coast: 0,
  sea: 0,
});

function pairLivingFrame(pair: PairEntry): AtlasFrameRect | undefined {
  const looks = pair.livingSuffixes ?? [""];
  const suffix = looks[variantIndex[pair.kind] % looks.length] ?? "";
  return showcase(
    `${pair.livingFamily}_SE${pair.level000 ? "_level000" : ""}${suffix}`,
  );
}
function pairWastedFrame(pair: PairEntry): AtlasFrameRect | undefined {
  const suffix = pair.wastedSuffixes[variantIndex[pair.kind]] ?? "";
  return showcase(
    `${pair.wastedFamily}_SE${pair.level000 ? "_level000" : ""}${suffix}`,
  );
}

// The river/lava-stream row switches shape rather than variant, and both
// thumbnails at once (see `docs.wastedLands.lavaShapes`).
// A lava stream rises from a lava spring on a small cone of its own, where a
// river rises from a mountain spring — the same corrie cut the map draws for
// a spring (textures.ts's RIVER_FAMILY), not the flat `rivertile_spring`
// placeholder.
type RiverShape = "straight" | "bend" | "bend60" | "spring";
const RIVER_SHAPE_FRAMES: Record<
  RiverShape,
  { living: string; wasted: string }
> = {
  straight: { living: "rivertile_SE", wasted: "lavastream_SE" },
  bend: { living: "rivertile_bend_SE", wasted: "lavastream_bend_SE" },
  bend60: { living: "rivertile_bend60_SE", wasted: "lavastream_bend60_SE" },
  spring: {
    living: "mountaintile_corrie_spring_SE",
    wasted: "mountaintile_volcano_lavaspring_flows_SE_level000",
  },
};
const riverShape = ref<RiverShape>("straight");
const riverLivingFrame = computed(() =>
  showcase(RIVER_SHAPE_FRAMES[riverShape.value].living),
);
const riverWastedFrame = computed(() =>
  showcase(RIVER_SHAPE_FRAMES[riverShape.value].wasted),
);

// --- Defences ------------------------------------------------------------

const DEFENCE_LEVELS = [0, 1, 2] as const;
const WALL_PIECES = [
  { id: "straight", family: "utgardwall_straight180" },
  { id: "gate", family: "utgardwall_gate180" },
  { id: "bend120", family: "utgardwall_bend120" },
  { id: "bend60", family: "utgardwall_bend60" },
  { id: "end", family: "utgardwall_end" },
  { id: "endCoast", family: "utgardwall_end_coast" },
] as const;
const towerLevel = ref(2);
const wallLevel = ref(2);
const wallPiece = ref<(typeof WALL_PIECES)[number]["id"]>("straight");
const towerFrame = computed(() =>
  showcase(`jotunwatchtower_SE_level00${towerLevel.value}`),
);
const wallFrame = computed(() => {
  const family = WALL_PIECES.find((p) => p.id === wallPiece.value)!.family;
  return showcase(`${family}_SE_level00${wallLevel.value}`);
});

// --- Endgame (docs/design/endgame.md) -------------------------------------

const ENDGAME_RULES = [
  "reveal",
  "fullBattles",
  "towers",
  "assault",
  "grace",
  "holding",
  "loot",
  "aggression",
  "walls",
  "breaching",
  "wallPace",
  "ram",
  "gateRule",
  "winning",
  "ageEnd",
] as const;
const JOTUNN_TIERS = [
  { id: "thrall", attack: 20, defense: 40 },
  { id: "warrior", attack: 120, defense: 150 },
  { id: "chieftain", attack: 300, defense: 400 },
] as const;
/** Garrison counts in `JOTUNN_TIERS` order. */
const JOTUNN_SITES = [
  { id: "watchtower", garrison: [40, 15, 2], guardRange: 5, regrowthHours: 24 },
  { id: "utgard", garrison: [300, 120, 20], guardRange: 8, regrowthHours: 48 },
] as const;
function defensePower(garrison: readonly number[]): number {
  return garrison.reduce(
    (sum, count, i) => sum + count * JOTUNN_TIERS[i]!.defense,
    0,
  );
}

// --- Naglfar (docs/design/endgame.md "Naglfar"): every number comes from the camp rules mirror (`campRules.ts`) ---

/** How far off the island's coast Naglfar lies, in hexes (`EndgameGenerator`'s Naglfar placement). */
const NAGLFAR_COAST = { min: 2, max: 4 } as const;
/** Naglfar's crew in the order the table lists it: the Naglfar itself, then its rime ships. */
const NAGLFAR_CREW = (["alpha", "adult"] as const).map((tier) => ({
  tier,
  count: fullGarrison("naglfar", 1)[tier],
  ...beastStats("naglfar", tier),
}));
const naglfarTotals = BEAST_TIERS.reduce(
  (sum, tier) => ({
    attack: sum.attack + fullGarrison("naglfar", 1)[tier] * beastStats("naglfar", tier).attack,
    defense: sum.defense + fullGarrison("naglfar", 1)[tier] * beastStats("naglfar", tier).defense,
  }),
  { attack: 0, defense: 0 },
);
/** A Snekkja has attack 60 (`unit-catalogue`): the spec's "about 1 000 Snekkjas" is the crew's attack over that. */
const SNEKKJA_ATTACK = 60;
const naglfarLoot = lootPoolByKind("naglfar", 1);
const fmt = (n: number) => n.toLocaleString(locale.value);
</script>

<template>
  <DocsPageLayout
    class="wasted-lands"
    :title="$t('docs.wastedLands.title')"
    caption="DOCS · WASTED LANDS"
    :intro="$t('docs.wastedLands.intro')"
  >
    <section id="lore" class="lore-section">
      <h2>{{ $t("docs.wastedLands.lore.heading") }}</h2>
      <p class="saga">{{ $t("docs.wastedLands.lore.p1") }}</p>
      <p class="saga">{{ $t("docs.wastedLands.lore.p2") }}</p>
      <p class="saga">{{ $t("docs.wastedLands.lore.p3") }}</p>
      <p class="saga">{{ $t("docs.wastedLands.lore.p4") }}</p>
      <p class="caption-note">{{ $t("docs.wastedLands.lore.caption") }}</p>
      <DocsHistoryNote><p>{{ $t("docs.wastedLands.history") }}</p></DocsHistoryNote>
    </section>

    <AnimationPausedNote />
    <section id="giants" class="giants-section">
      <div class="giant-card">
        <h2>{{ $t("docs.wastedLands.utgard.heading") }}</h2>
        <p>{{ $t("docs.wastedLands.utgard.body") }}</p>
        <DocsAdminNote>{{ $t("docs.wastedLands.utgard.techNote") }}</DocsAdminNote>
        <div class="giant-box">
          <AnimatedGiant
            v-if="utgardHasAnim"
            family="giantutgard"
            top-category="buildings-static"
            plate-family="wasteland"
            :orientation="utgardCamera"
          />
          <AtlasSprite
            v-else-if="utgardFrame"
            :frame="utgardFrame"
            :style="fit(utgardFrame, GIANT_BOX_H)"
          />
        </div>
        <div v-if="utgardCameras.length" class="camera-pills">
          <span class="variants-label">{{
            $t("docs.wastedLands.utgard.camera")
          }}</span>
          <button
            v-for="cam in utgardCameras"
            :key="cam"
            type="button"
            class="variant-button"
            :class="{ active: utgardCamera === cam }"
            @click="utgardCamera = cam"
          >
            {{ cam }}
          </button>
        </div>
      </div>

      <div class="giant-card">
        <h2>{{ $t("docs.wastedLands.volcano.heading") }}</h2>
        <p>{{ $t("docs.wastedLands.volcano.body") }}</p>
        <div class="giant-box">
          <AnimatedGiant
            v-if="volcanoHasAnim"
            family="giantvolcano_wasted"
            top-category="terrain"
            plate-family="wasteland"
            :orientation="volcanoCamera"
          />
          <AtlasSprite
            v-else-if="volcanoFrame"
            :frame="volcanoFrame"
            :style="fit(volcanoFrame, GIANT_BOX_H)"
          />
        </div>
        <div v-if="volcanoCameras.length" class="camera-pills">
          <span class="variants-label">{{
            $t("docs.wastedLands.utgard.camera")
          }}</span>
          <button
            v-for="cam in volcanoCameras"
            :key="cam"
            type="button"
            class="variant-button"
            :class="{ active: volcanoCamera === cam }"
            @click="volcanoCamera = cam"
          >
            {{ cam }}
          </button>
        </div>
      </div>
    </section>

    <section id="defences" class="defences-section">
      <h2>{{ $t("docs.wastedLands.defences.heading") }}</h2>
      <p>{{ $t("docs.wastedLands.defences.body") }}</p>
      <UtgardExample />
      <DocsAdminNote>{{ $t("docs.wastedLands.defences.wallsTechNote") }}</DocsAdminNote>
      <div class="giants-section">
        <div class="giant-card">
          <h3>{{ $t("docs.wastedLands.defences.watchtower.heading") }}</h3>
          <p>{{ $t("docs.wastedLands.defences.watchtower.body") }}</p>
          <div class="giant-box defence-box">
            <AtlasSprite
              v-if="towerFrame"
              :frame="towerFrame"
              :style="fit(towerFrame, DEFENCE_BOX_H)"
            />
          </div>
          <div class="camera-pills">
            <span class="variants-label">{{
              $t("docs.wastedLands.defences.level")
            }}</span>
            <button
              v-for="level in DEFENCE_LEVELS"
              :key="level"
              type="button"
              class="variant-button"
              :class="{ active: towerLevel === level }"
              @click="towerLevel = level"
            >
              {{ level + 1 }}
            </button>
          </div>
        </div>

        <div class="giant-card">
          <h3>{{ $t("docs.wastedLands.defences.walls.heading") }}</h3>
          <p>{{ $t("docs.wastedLands.defences.walls.body") }}</p>
          <div class="giant-box defence-box">
            <AtlasSprite
              v-if="wallFrame"
              :frame="wallFrame"
              :style="fit(wallFrame, DEFENCE_BOX_H)"
            />
          </div>
          <div class="camera-pills">
            <span class="variants-label">{{
              $t("docs.wastedLands.defences.walls.piece")
            }}</span>
            <button
              v-for="piece in WALL_PIECES"
              :key="piece.id"
              type="button"
              class="variant-button"
              :class="{ active: wallPiece === piece.id }"
              @click="wallPiece = piece.id"
            >
              {{ t(`docs.wastedLands.defences.pieces.${piece.id}`) }}
            </button>
          </div>
          <div class="camera-pills level-pills">
            <span class="variants-label">{{
              $t("docs.wastedLands.defences.level")
            }}</span>
            <button
              v-for="level in DEFENCE_LEVELS"
              :key="level"
              type="button"
              class="variant-button"
              :class="{ active: wallLevel === level }"
              @click="wallLevel = level"
            >
              {{ level + 1 }}
            </button>
          </div>
        </div>
      </div>
    </section>

    <section id="endgame" class="endgame-section">
      <h2>{{ $t("docs.wastedLands.endgame.heading") }}</h2>
      <p class="caption-note">{{ $t("docs.wastedLands.endgame.status") }}</p>
      <p>{{ $t("docs.wastedLands.endgame.body") }}</p>
      <ul class="endgame-rules">
        <li v-for="rule in ENDGAME_RULES" :key="rule">
          {{ $t(`docs.wastedLands.endgame.rules.${rule}`) }}
        </li>
      </ul>

      <h3>{{ $t("docs.wastedLands.endgame.tiers.heading") }}</h3>
      <table class="endgame-table">
        <thead>
          <tr>
            <th>{{ $t("docs.wastedLands.endgame.tiers.tier") }}</th>
            <th>{{ $t("docs.wastedLands.endgame.tiers.attack") }}</th>
            <th>{{ $t("docs.wastedLands.endgame.tiers.defense") }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="tier in JOTUNN_TIERS" :key="tier.id">
            <td>{{ $t(`docs.wastedLands.endgame.tiers.${tier.id}`) }}</td>
            <td>{{ tier.attack }}</td>
            <td>{{ tier.defense }}</td>
          </tr>
        </tbody>
      </table>

      <h3>{{ $t("docs.wastedLands.endgame.sites.heading") }}</h3>
      <table class="endgame-table">
        <thead>
          <tr>
            <th>{{ $t("docs.wastedLands.endgame.sites.site") }}</th>
            <th v-for="tier in JOTUNN_TIERS" :key="tier.id">
              {{ $t(`docs.wastedLands.endgame.tiers.${tier.id}`) }}
            </th>
            <th>{{ $t("docs.wastedLands.endgame.sites.defensePower") }}</th>
            <th>{{ $t("docs.wastedLands.endgame.sites.guardRange") }}</th>
            <th>{{ $t("docs.wastedLands.endgame.sites.regrowth") }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="site in JOTUNN_SITES" :key="site.id">
            <td>{{ $t(`docs.wastedLands.endgame.sites.${site.id}`) }}</td>
            <td v-for="(count, i) in site.garrison" :key="i">{{ count }}</td>
            <td>{{ defensePower(site.garrison).toLocaleString(locale) }}</td>
            <td>{{ site.guardRange }}</td>
            <td>
              {{
                $t("docs.wastedLands.endgame.sites.hours", {
                  n: site.regrowthHours,
                })
              }}
            </td>
          </tr>
        </tbody>
      </table>

      <section id="naglfar" class="naglfar-section">
        <h3>{{ $t("docs.wastedLands.naglfar.heading") }}</h3>
        <p>
          {{
            $t("docs.wastedLands.naglfar.body", {
              min: NAGLFAR_COAST.min,
              max: NAGLFAR_COAST.max,
            })
          }}
        </p>
        <DocsHistoryNote
          ><p>{{ $t("docs.wastedLands.naglfar.history") }}</p></DocsHistoryNote
        >
        <h4>{{ $t("docs.wastedLands.naglfar.crew.heading") }}</h4>
        <table class="endgame-table" data-testid="naglfar-crew">
          <thead>
            <tr>
              <th>{{ $t("docs.wastedLands.naglfar.crew.ship") }}</th>
              <th>{{ $t("docs.wastedLands.naglfar.crew.count") }}</th>
              <th>{{ $t("docs.wastedLands.naglfar.crew.attack") }}</th>
              <th>{{ $t("docs.wastedLands.naglfar.crew.defense") }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in NAGLFAR_CREW" :key="row.tier">
              <td>{{ beastName("naglfar", row.tier) }}</td>
              <td>{{ fmt(row.count) }}</td>
              <td>{{ fmt(row.attack) }}</td>
              <td>{{ fmt(row.defense) }}</td>
            </tr>
          </tbody>
        </table>
        <p>
          {{
            $t("docs.wastedLands.naglfar.crew.total", {
              attack: fmt(naglfarTotals.attack),
              defense: fmt(naglfarTotals.defense),
              snekkjas: fmt(Math.round(naglfarTotals.attack / SNEKKJA_ATTACK)),
            })
          }}
        </p>
        <ul class="endgame-rules">
          <li>
            {{
              $t("docs.wastedLands.naglfar.rules.guard", {
                range: campGuardRange("naglfar", 1),
              })
            }}
          </li>
          <li>
            {{
              $t("docs.wastedLands.naglfar.rules.calm", {
                n: EndgameCalmHours,
              })
            }}
          </li>
          <li>
            {{
              $t("docs.wastedLands.naglfar.rules.beaten", {
                grace: EndgameTakenGraceHours,
                regrow: NaglfarRegrowHours,
              })
            }}
          </li>
          <li>{{ $t("docs.wastedLands.naglfar.rules.noGate") }}</li>
          <li>
            {{
              $t("docs.wastedLands.naglfar.rules.loot", {
                pool: fmt(NaglfarLootPool),
                iron: fmt(naglfarLoot.iron),
                wood: fmt(naglfarLoot.wood),
                brick: fmt(naglfarLoot.stone),
              })
            }}
          </li>
        </ul>
        <DocsAdminNote>{{
          $t("docs.wastedLands.naglfar.placementNote", {
            min: NAGLFAR_COAST.min,
            max: NAGLFAR_COAST.max,
          })
        }}</DocsAdminNote>
        <DocsAdminNote>{{ $t("docs.wastedLands.naglfar.artNote") }}</DocsAdminNote>
      </section>
    </section>

    <DocsAdminNote id="island" as="section" class="island-section">
      <h2>{{ $t("docs.wastedLands.island.heading") }}</h2>
      <p>{{ $t("docs.wastedLands.island.body") }}</p>
      <WastedIsland />
    </DocsAdminNote>

    <section id="pairs" class="pairs-section">
      <h2>{{ $t("docs.wastedLands.pairs.heading") }}</h2>
      <p>{{ $t("docs.wastedLands.pairs.body") }}</p>

      <div
        v-for="pair in PAIRS.slice(0, 3)"
        :key="pair.kind"
        :id="`pair-${pair.kind}`"
        class="pair-row"
      >
        <div class="pair-thumbs">
          <div class="thumb-col">
            <span class="thumb-caption">{{
              $t("docs.wastedLands.pairs.living")
            }}</span>
            <div class="thumb floating-art">
              <span class="floating-art-shadow" aria-hidden="true" />
              <AtlasSprite
                v-if="pairLivingFrame(pair)"
                :frame="pairLivingFrame(pair)!"
                :style="fit(pairLivingFrame(pair), THUMB_BOX_H)"
              />
            </div>
            <span class="thumb-name">{{
              t(`docs.wastedLands.tiles.${pair.kind}.living`)
            }}</span>
          </div>
          <span class="pair-arrow">→</span>
          <div class="thumb-col">
            <span class="thumb-caption">{{
              $t("docs.wastedLands.pairs.wasted")
            }}</span>
            <div class="thumb floating-art">
              <span class="floating-art-shadow" aria-hidden="true" />
              <AtlasSprite
                v-if="pairWastedFrame(pair)"
                :frame="pairWastedFrame(pair)!"
                :style="fit(pairWastedFrame(pair), THUMB_BOX_H)"
              />
            </div>
            <span class="thumb-name">{{
              t(`docs.wastedLands.tiles.${pair.kind}.wasted`)
            }}</span>
          </div>
        </div>
        <p class="pair-lore">
          {{ t(`docs.wastedLands.tiles.${pair.kind}.lore`) }}
        </p>
        <div v-if="pair.wastedSuffixes.length > 1" class="variants">
          <span class="variants-label">{{
            $t("docs.wastedLands.pairs.looks")
          }}</span>
          <button
            v-for="(suffix, i) in pair.wastedSuffixes"
            :key="suffix"
            type="button"
            class="variant-button"
            :class="{ active: variantIndex[pair.kind] === i }"
            @click="variantIndex[pair.kind] = i"
          >
            {{ i + 1 }}
          </button>
        </div>
      </div>

      <div id="pair-mountain" class="pair-row">
        <div class="pair-thumbs">
          <div class="thumb-col">
            <span class="thumb-caption">{{
              $t("docs.wastedLands.pairs.living")
            }}</span>
            <div class="thumb floating-art">
              <span class="floating-art-shadow" aria-hidden="true" />
              <AtlasSprite
                v-if="pairLivingFrame(PAIRS[3]!)"
                :frame="pairLivingFrame(PAIRS[3]!)!"
                :style="fit(pairLivingFrame(PAIRS[3]!), THUMB_BOX_H)"
              />
            </div>
            <span class="thumb-name">{{
              t("docs.wastedLands.tiles.mountain.living")
            }}</span>
          </div>
          <span class="pair-arrow">→</span>
          <div class="thumb-col">
            <span class="thumb-caption">{{
              $t("docs.wastedLands.pairs.wasted")
            }}</span>
            <div class="thumb floating-art">
              <span class="floating-art-shadow" aria-hidden="true" />
              <AtlasSprite
                v-if="pairWastedFrame(PAIRS[3]!)"
                :frame="pairWastedFrame(PAIRS[3]!)!"
                :style="fit(pairWastedFrame(PAIRS[3]!), THUMB_BOX_H)"
              />
            </div>
            <span class="thumb-name">{{
              t("docs.wastedLands.tiles.mountain.wasted")
            }}</span>
          </div>
        </div>
        <p class="pair-lore">
          {{ t("docs.wastedLands.tiles.mountain.lore") }}
        </p>
      </div>

      <div id="pair-river" class="pair-row">
        <div class="pair-thumbs">
          <div class="thumb-col">
            <span class="thumb-caption">{{
              $t("docs.wastedLands.pairs.living")
            }}</span>
            <div class="thumb floating-art">
              <span class="floating-art-shadow" aria-hidden="true" />
              <AtlasSprite
                v-if="riverLivingFrame"
                :frame="riverLivingFrame"
                :style="fit(riverLivingFrame, THUMB_BOX_H)"
              />
            </div>
            <span class="thumb-name">{{
              t("docs.wastedLands.tiles.river.living")
            }}</span>
          </div>
          <span class="pair-arrow">→</span>
          <div class="thumb-col">
            <span class="thumb-caption">{{
              $t("docs.wastedLands.pairs.wasted")
            }}</span>
            <div class="thumb floating-art">
              <span class="floating-art-shadow" aria-hidden="true" />
              <AtlasSprite
                v-if="riverWastedFrame"
                :frame="riverWastedFrame"
                :style="fit(riverWastedFrame, THUMB_BOX_H)"
              />
            </div>
            <span class="thumb-name">{{
              t("docs.wastedLands.tiles.river.wasted")
            }}</span>
          </div>
        </div>
        <p class="pair-lore">{{ t("docs.wastedLands.tiles.river.lore") }}</p>
        <div class="variants">
          <span class="variants-label">{{
            $t("docs.wastedLands.pairs.looks")
          }}</span>
          <button
            v-for="shape in ['straight', 'bend', 'bend60', 'spring'] as const"
            :key="shape"
            type="button"
            class="variant-button"
            :class="{ active: riverShape === shape }"
            @click="riverShape = shape"
          >
            {{ t(`docs.wastedLands.lavaShapes.${shape}`) }}
          </button>
        </div>
      </div>

      <div
        v-for="pair in PAIRS.slice(4)"
        :key="pair.kind"
        :id="`pair-${pair.kind}`"
        class="pair-row"
      >
        <div class="pair-thumbs">
          <div class="thumb-col">
            <span class="thumb-caption">{{
              $t("docs.wastedLands.pairs.living")
            }}</span>
            <div class="thumb floating-art">
              <span class="floating-art-shadow" aria-hidden="true" />
              <AtlasSprite
                v-if="pairLivingFrame(pair)"
                :frame="pairLivingFrame(pair)!"
                :style="fit(pairLivingFrame(pair), THUMB_BOX_H)"
              />
            </div>
            <span class="thumb-name">{{
              t(`docs.wastedLands.tiles.${pair.kind}.living`)
            }}</span>
          </div>
          <span class="pair-arrow">→</span>
          <div class="thumb-col">
            <span class="thumb-caption">{{
              $t("docs.wastedLands.pairs.wasted")
            }}</span>
            <div class="thumb floating-art">
              <span class="floating-art-shadow" aria-hidden="true" />
              <AtlasSprite
                v-if="pairWastedFrame(pair)"
                :frame="pairWastedFrame(pair)!"
                :style="fit(pairWastedFrame(pair), THUMB_BOX_H)"
              />
            </div>
            <span class="thumb-name">{{
              t(`docs.wastedLands.tiles.${pair.kind}.wasted`)
            }}</span>
          </div>
        </div>
        <p class="pair-lore">
          {{ t(`docs.wastedLands.tiles.${pair.kind}.lore`) }}
        </p>
        <div v-if="pair.wastedSuffixes.length > 1" class="variants">
          <span class="variants-label">{{
            $t("docs.wastedLands.pairs.looks")
          }}</span>
          <button
            v-for="(suffix, i) in pair.wastedSuffixes"
            :key="suffix"
            type="button"
            class="variant-button"
            :class="{ active: variantIndex[pair.kind] === i }"
            @click="variantIndex[pair.kind] = i"
          >
            {{ i + 1 }}
          </button>
        </div>
      </div>
    </section>
  </DocsPageLayout>
</template>

<style scoped>
section {
  margin-top: 40px;
  scroll-margin-top: 84px;
}
h2 {
  margin: 0 0 12px;
}

.lore-section .saga {
  font-size: 15px;
  line-height: 1.7;
  border-left: 3px solid var(--gold);
  padding-left: 16px;
  margin: 0 0 14px;
  max-width: 68ch;
}
.caption-note {
  margin-top: 10px;
  font-size: 12px;
  font-style: italic;
  color: var(--muted-2, var(--muted));
}

.giants-section {
  display: flex;
  flex-wrap: wrap;
  gap: 20px;
}
.giant-card {
  flex: 1 1 320px;
  min-width: 280px;
  padding: 18px 20px;
  border: 1px solid var(--panel-border);
  border-radius: 10px;
  background: var(--panel, #1c1710);
}
.giant-card p {
  color: var(--muted);
  font-size: 13px;
  line-height: 1.6;
}
.giant-box {
  height: 320px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: #0b1116;
  border-radius: 8px;
  border: 1px solid var(--panel-border);
  overflow: hidden;
  margin-bottom: 10px;
  position: relative;
}
.endgame-rules li {
  margin-bottom: 0.4rem;
}
.endgame-table {
  border-collapse: collapse;
  margin: 0.5rem 0 1.25rem;
  font-variant-numeric: tabular-nums;
  display: block;
  overflow-x: auto;
  max-width: 100%;
}
.endgame-table th,
.endgame-table td {
  padding: 0.3rem 0.75rem;
  text-align: right;
  border-bottom: 1px solid var(--border, rgba(127, 127, 127, 0.3));
  white-space: nowrap;
}
.endgame-table th:first-child,
.endgame-table td:first-child {
  text-align: left;
}
.defences-section {
  margin-top: 32px;
}
.defences-section .giants-section {
  margin-top: 12px;
}
.giant-card h3 {
  margin: 0 0 4px;
}
.defence-box {
  height: 240px;
}
.level-pills {
  margin-top: 8px;
}
.camera-pills {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 8px;
}

.pairs-section .pair-row {
  margin-top: 26px;
  padding-top: 18px;
  border-top: 1px solid var(--panel-border);
  scroll-margin-top: 84px;
}
.pair-row:first-of-type {
  border-top: none;
  padding-top: 0;
}
.pair-thumbs {
  display: flex;
  align-items: center;
  gap: 14px;
}
.thumb-col {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
}
.thumb-caption {
  font-size: 10px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--muted);
}
.thumb {
  display: flex;
  align-items: flex-end;
  justify-content: center;
  width: 120px;
  /* THUMB_BOX_H (148) plus .floating-art's 10px ground-shadow strip. */
  height: 160px;
}
.thumb-name {
  font-size: 12px;
  color: var(--text);
}
.pair-arrow {
  font-size: 20px;
  color: var(--muted);
}
.pair-lore {
  margin: 10px 0 0;
  font-size: 13px;
  color: var(--muted);
  line-height: 1.5;
  max-width: 60ch;
}
.variants,
.variants-label {
  display: flex;
}
.variants {
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 8px;
  margin-top: 10px;
}
.variants-label {
  font-size: 11px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--muted);
  margin-right: 4px;
  align-items: center;
}
.variant-button {
  background: var(--panel, #1c1710);
  border: 1px solid var(--panel-border);
  color: var(--muted);
  padding: 5px 12px;
  border-radius: 999px;
  cursor: pointer;
  font-size: 12px;
  font-family: inherit;
}
.variant-button:hover {
  color: var(--text);
  border-color: var(--gold);
}
.variant-button.active {
  color: #20160a;
  background: var(--gold);
  border-color: var(--gold);
}
.breadcrumb {
  display: inline-block;
  margin-bottom: 12px;
  font-size: 13px;
  color: var(--muted);
  text-decoration: none;
}
.breadcrumb:hover {
  color: var(--gold);
  text-decoration: underline;
}
</style>
