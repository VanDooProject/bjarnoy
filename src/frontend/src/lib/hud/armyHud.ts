// The map HUD's armies: what the building HUD (components/hud/BuildingHudLayer.vue) shows for the armies standing or marching on a
// hex. One line per army - the owner dot, a chip per unit type with its count, and on the march the time left in gold with the
// bar under it - in a chips pill on a hex without a building marker, at the foot of the building's box on a hex with one. Pure:
// the overlay's army markers in, lines out; the layer renders them (BuildingHudBox.vue's army block).
import { routeProgressAt } from '../units/armyProgress';
import { isCampLandMarkerId, markerLiveCoord } from '../map/armyOverlay';
import { armyOwnerColor } from '../map/realmColours';
import { cssColor } from '../map/mapLabelOverlay';
import type { ArmyOverlayMarker } from '../map/HexMapRenderer';

/** A line lists this many unit types, the biggest stacks; the rest is summed into a muted "+n". */
export const ARMY_HUD_CHIPS = 3;

export interface ArmyHudLine {
  id: string;
  /** The owner dot (`armyOwnerColor`), as CSS. */
  color: string;
  /** The biggest stacks, biggest first (a tie keeps the army's own order). */
  chips: { unit: string; count: number }[];
  /** Units in the stacks not listed (0: every stack has its chip). */
  more: number;
  /** Every unit of the army: the levels-only look's single number. */
  total: number;
  /** Own armies on the march: time left on the current leg and how far along it they are (0-1). Foreign armies show none. */
  march: { secondsLeft: number; progress: number } | null;
  /** On the march, own or foreign: a leg not yet arrived. Its marker moves, and so does its pill. */
  moving: boolean;
}

type RouteProgress = NonNullable<ReturnType<typeof routeProgressAt>>;

/** How far along its leg an army on the march is (own or foreign), or null for one standing, arrived or without a movement. */
function liveProgress(army: ArmyOverlayMarker, nowMs: number): RouteProgress | null {
  const m = army.movement;
  if (!m) return null;
  const progress = routeProgressAt(m.path, m.cumulativeHours, m.edgeHours, m.departedAtMs, m.arrivesAtMs, nowMs);
  return progress && !progress.arrived ? progress : null;
}

/**
 * The time left and the share of the leg behind an own army on the march, or null. A foreign army's `movement` is only the stretch
 * of its route we can see (`foreignArmyMarker`), so its end is not where the army is going: no time for it.
 */
function marchOf(army: ArmyOverlayMarker, progress: RouteProgress | null, nowMs: number): ArmyHudLine['march'] {
  const m = army.movement;
  if (!m || army.foreign || !progress) return null;
  return { secondsLeft: Math.max(0, (m.arrivesAtMs - nowMs) / 1000), progress: progress.overall };
}

/** The HUD line of one army marker, or null for one without units. */
export function armyHudLine(army: ArmyOverlayMarker, nowMs: number): ArmyHudLine | null {
  const stacks = (army.stacks ?? []).filter((s) => s.count > 0);
  if (stacks.length === 0) return null;
  const sorted = stacks.map((s, i) => ({ s, i })).sort((a, b) => b.s.count - a.s.count || a.i - b.i).map(({ s }) => ({ unit: s.unit, count: s.count }));
  const progress = liveProgress(army, nowMs);
  const chips = sorted.slice(0, ARMY_HUD_CHIPS);
  const total = sorted.reduce((sum, s) => sum + s.count, 0);
  return {
    id: army.id,
    color: cssColor(armyOwnerColor(army)),
    chips,
    more: total - chips.reduce((sum, s) => sum + s.count, 0),
    total,
    march: marchOf(army, progress, nowMs),
    moving: progress !== null,
  };
}

/** Own armies first (the selected one before the rest), then the others; bigger before smaller. */
function lineOrder(a: { army: ArmyOverlayMarker; line: ArmyHudLine }, b: { army: ArmyOverlayMarker; line: ArmyHudLine }): number {
  const rank = (x: ArmyOverlayMarker) => (x.foreign ? 2 : x.selected ? 0 : 1);
  return rank(a.army) - rank(b.army) || b.line.total - a.line.total;
}

/**
 * Every army marker's line, by the hex (`q,r`) it counts as standing on (`markerLiveCoord`: on the march, the end of its step it is
 * nearer to). A beach camp's second, land marker (`isCampLandMarkerId`) adds no line: the army is its fleet's.
 */
export function armyHudLines(armies: readonly ArmyOverlayMarker[], nowMs: number): Map<string, ArmyHudLine[]> {
  const byHex = new Map<string, { army: ArmyOverlayMarker; line: ArmyHudLine }[]>();
  for (const army of armies) {
    if (isCampLandMarkerId(army.id)) continue;
    const line = armyHudLine(army, nowMs);
    if (!line) continue;
    const at = markerLiveCoord(army, nowMs);
    const key = `${at.q},${at.r}`;
    const list = byHex.get(key);
    if (list) list.push({ army, line });
    else byHex.set(key, [{ army, line }]);
  }
  const out = new Map<string, ArmyHudLine[]>();
  for (const [key, list] of byHex) out.set(key, list.sort(lineOrder).map((x) => x.line));
  return out;
}

export interface ArmyPillGroup {
  /** `a:${armyId}`: stable while the army marches from hex to hex, and while the order of a hex's lines changes. */
  key: string;
  /** The hex (`q,r`) the lines count as standing on right now. */
  hexKey: string;
  /** The army the pill is keyed by and placed at: the marching army, or of the standing ones the one with the smallest id. */
  armyId: string;
  /** A marching army's own pill (it rides on the army), not the standing armies' shared one. */
  moving: boolean;
  lines: ArmyHudLine[];
}

/**
 * The chips pills of the hexes without a building marker (`marked` holds the hexes with one). Armies standing on a hex share one
 * pill there; an army on the march has a pill of its own that the layer places at the army's drawn point, so the pill keeps its key
 * from hex to hex.
 */
export function armyPills(lines: ReadonlyMap<string, readonly ArmyHudLine[]>, marked: ReadonlySet<string>): ArmyPillGroup[] {
  const out: ArmyPillGroup[] = [];
  for (const [hexKey, hexLines] of lines) {
    if (marked.has(hexKey)) continue;
    const standing = hexLines.filter((l) => !l.moving);
    if (standing.length > 0) {
      // Not the first line: the selected army comes first, so selecting another one on the hex would re-make the pill.
      const lead = standing.reduce((a, l) => (l.id < a.id ? l : a)).id;
      out.push({ key: `a:${lead}`, hexKey, armyId: lead, moving: false, lines: standing });
    }
    for (const line of hexLines) {
      if (line.moving) out.push({ key: `a:${line.id}`, hexKey, armyId: line.id, moving: true, lines: [line] });
    }
  }
  return out;
}

/** What a box made of these lines looks like, without the ticking time: the same string, the same layout. */
export function armyLinesSignature(lines: readonly ArmyHudLine[] | null | undefined, compact = false): string {
  if (!lines?.length) return '';
  return `army${compact ? ':c' : ''}:${lines.map((l) => `${l.chips.map((c) => c.unit).join('+')}${l.more ? '+' : ''}${l.march ? ':m' : ''}`).join(',')}`;
}

/**
 * Which of a box's building rows still fit next to its army block (design A of the army HUD study): the army block always shows,
 * then the rows are taken in their order, each one only if the box stays within `budget`; a row that would not fit is dropped and
 * the next ones are still tried. `heights` are the rows' own heights, `gap` the space between two parts, all in the same unit.
 */
export function fitBuildingRows(heights: readonly number[], armyHeight: number, gap: number, budget: number): boolean[] {
  let used = armyHeight;
  return heights.map((h) => {
    const next = used + gap + h;
    // Half a pixel of slack: measured heights carry sub-pixel rounding.
    if (next > budget + 0.5) return false;
    used = next;
    return true;
  });
}
