// Regenerates src/shared/river-pathing-golden.json from the frontend pathfinder (hexPath.ts) and wide-river rule (isWideRiverTile, riverGenerator.ts).
//   cd src/frontend && npx tsx ../../scripts/regen-goldens/river-pathing-golden.ts
// The terrain patches, river tiles and cases below are the INPUTS; every expected path and hour figure is computed here by the
// frontend implementation and then asserted independently by HexPathfinderGoldenTests.cs (backend) and hexPath.golden.test.ts.
import { writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { coordKey, type AxialCoord } from '../../src/frontend/src/lib/hex/coords';
import { findPath, hoursFrom, pathCost, reachableRange, type PathContext } from '../../src/frontend/src/lib/map/hexPath';
import { bridgeRestrictions, type Fords, type StandingBridges } from '../../src/frontend/src/lib/map/bridgeMovement';
import { palisadeRestrictions, type PalisadeWalls } from '../../src/frontend/src/lib/map/palisadeMovement';
import { isWideRiverTile } from '../../src/frontend/src/lib/map/riverGenerator';
import type { RiverTile, Terrain } from '../../src/frontend/src/lib/map/types';

const out = resolve(dirname(fileURLToPath(import.meta.url)), '../../src/shared/river-pathing-golden.json');

// Terrain: any hex not listed is sea. Patches are 1000 hexes apart in spirit (distinct q ranges) so a search never leaks between them.
const terrain: Record<string, Terrain> = {};
const put = (q: number, r: number, t: Terrain) => (terrain[`${q},${r}`] = t);

// 0..2: a one-hex corridor with a stream in the middle (the only way over).
for (const q of [0, 1, 2]) put(q, 0, 'grass');
// 10..12: a stream with a two-hex grass detour around it.
for (const [q, r] of [[10, 0], [11, 0], [11, -1], [12, -1], [12, 0]] as const) put(q, r, 'grass');
// 20..23: two mountain hexes between the endpoints, with a grass detour above them.
for (const [q, r, t] of [[20, 0, 'grass'], [21, 0, 'mountain'], [22, 0, 'mountain'], [23, 0, 'grass'], [21, -1, 'grass'], [22, -1, 'grass'], [23, -1, 'grass']] as const) put(q, r, t);
// 30..32: a mountain between the endpoints and no way round.
for (const [q, t] of [[30, 'grass'], [31, 'mountain'], [32, 'grass']] as const) put(q, 0, t);
// 40..42: a stream running over the mountain in the middle (walkable at a flat 9).
for (const [q, t] of [[40, 'grass'], [41, 'mountain'], [42, 'grass']] as const) put(q, 0, t);
// 50..52: a wide river between the endpoints and no way round.
for (const q of [50, 51, 52]) put(q, 0, 'grass');
// 60..62: a river-stream Y (a stream joining a river) between the endpoints; its two feeders are the only other land.
for (const [q, r] of [[60, 0], [61, 0], [62, 0], [61, -1], [60, 1]] as const) put(q, r, 'grass');

// 200..224 x -14..0: a wide open grass patch (25 x 15 hexes). The endpoints sit off every hex axis, so the A* route (an axis leg plus a
// diagonal one) is straightened into one straight hex line.
for (let q = 200; q <= 224; q++) for (let r = -14; r <= 0; r++) put(q, r, 'grass');

// Palisades: four strips (q0 .. q0+6, r -3..3, everything else sea) with a wall down the column q0+3; the endpoints are (q0+1, 0) and (q0+5, 0).
// 70: a wall closed at both ends by a mountain, with a gate in the middle (owner A's). 80: the same without the gate.
// 90: a wall that stops one hex short of the sea at the bottom (half-open end, crossed at the ground plus 3), a mountain closing the top.
// 100: the same wall, but a mountain at the bottom end seals it.
const walls: { q: number; r: number; gate?: boolean }[] = [];
const wallStrip = (q0: number, fromR: number, toR: number, mountainTop: boolean, bottom: 'mountainBelow' | 'mountainAtTip' | 'sea', gateAtR?: number) => {
  for (let q = q0; q <= q0 + 6; q++) for (let r = -3; r <= 3; r++) put(q, r, 'grass');
  if (mountainTop) put(q0 + 3, -4, 'mountain');
  if (bottom === 'mountainBelow') put(q0 + 3, 4, 'mountain');
  if (bottom === 'mountainAtTip') put(q0 + 3, 3, 'mountain');
  if (bottom === 'sea') delete terrain[`${q0 + 3},3`];
  for (let r = fromR; r <= toR; r++) walls.push(r === gateAtR ? { q: q0 + 3, r, gate: true } : { q: q0 + 3, r });
};
wallStrip(70, -3, 3, true, 'mountainBelow', 0);
wallStrip(80, -3, 3, true, 'mountainBelow');
wallStrip(90, -3, 2, true, 'sea');
wallStrip(100, -3, 2, true, 'mountainAtTip');
// Walls belong to this owner; an "enemy" army is any other.
const OWNER = 'owner-a';
const wallMap: PalisadeWalls = new Map(walls.map((w) => [coordKey(w), { gate: w.gate ?? false, owner: OWNER }]));


// Bridges: five one-hex corridors, each a wide river hex (straight, river width, fed from the west) between two grass hexes on each side,
// everything else sea; the endpoints are (q0+1, 0) and (q0+3, 0). The bridge stands on the river hex (q0+2, 0): 110 a level-1 causeway,
// 120 a level-2 footbridge, 130 a level-3 king's bridge over forest, 140 a level-4 guarded bridge over sand (both priced 1.0 + 0.5 = 1.5 whatever the
// ground, the guarded one for its owner and friends only), 150 a level-0 foundation (opens nothing).
const bridges: { q: number; r: number; level: number }[] = [];
const bridgeCorridor = (q0: number, level: number, under: Terrain) => {
  for (const q of [q0, q0 + 1, q0 + 3, q0 + 4]) put(q, 0, 'grass');
  put(q0 + 2, 0, under);
  bridges.push({ q: q0 + 2, r: 0, level });
};
bridgeCorridor(110, 1, 'grass');
bridgeCorridor(120, 2, 'grass');
bridgeCorridor(130, 3, 'forest');
bridgeCorridor(140, 4, 'sand');
bridgeCorridor(150, 0, 'grass');
// Fords (bear rapids): the same corridor shape, the wide river hex (q0+2, 0) a ford. 230 a bare ford (9 for every army); 240 a ford with a level-3
// king's bridge on it (the bridge's 1.5 wins); 250 a ford with a level-4 guarded bridge (an enemy is shut out: the bridge wins, there is no other way over).
const fords: { q: number; r: number }[] = [];
const fordCorridor = (q0: number, bridgeLevel?: number) => {
  for (const q of [q0, q0 + 1, q0 + 3, q0 + 4]) put(q, 0, 'grass');
  put(q0 + 2, 0, 'grass');
  if (bridgeLevel !== undefined) bridges.push({ q: q0 + 2, r: 0, level: bridgeLevel });
  fords.push({ q: q0 + 2, r: 0 });
};
fordCorridor(230);
fordCorridor(240, 3);
fordCorridor(250, 4);
// 160..162: grass, forest, grass in a row (a step is billed half and half). 170: a wall strip like 70/80 whose middle hex (173,0) lies on forest,
// so an army standing under its own wall leaves it at the forest's price.
for (const [q, t] of [[160, 'grass'], [161, 'forest'], [162, 'grass']] as const) put(q, 0, t);
wallStrip(170, -3, 3, true, 'mountainBelow');
put(173, 0, 'forest');
// Bridges belong to the same owner as the walls; a "friend" army belongs to another owner whose friends include it.
const FRIEND = 'owner-friend';
const bridgeMap: StandingBridges = new Map(bridges.filter((b) => b.level >= 1).map((b) => [coordKey(b), { level: b.level, owner: OWNER }]));

const fordSet: Fords = { hexes: new Set(fords.map(coordKey)), riverCrossingCost: 8.0 };

const tile = (q: number, r: number, shape: RiverTile['shape'], width: RiverTile['width'], inDirections: RiverTile['inDirections'], outDirection: RiverTile['outDirection']): RiverTile => ({
  q, r, shape, width, inDirections, outDirection,
});
const riverTiles: RiverTile[] = [
  tile(1, 0, 'straight', 'stream', ['W'], 'E'),
  tile(11, 0, 'straight', 'stream', ['W'], 'E'),
  tile(41, 0, 'straight', 'stream', ['W'], 'E'),
  tile(51, 0, 'straight', 'river', ['W'], 'E'),
  // The Y: a river feeds it from the NW, a stream from the SW, the river flows out east.
  tile(61, -1, 'straight', 'river', [], 'SE'),
  tile(60, 1, 'spring', 'stream', [], 'NE'),
  tile(61, 0, 'confluence', 'riverstream', ['NW', 'SW'], 'E'),
  // The bridge corridors' wide river hexes.
  ...bridges.map((b) => tile(b.q, b.r, 'straight', 'river', ['W'], 'E')),
  // The ford corridors' wide river hexes (the bridged ones are in the list above already).
  ...fords.filter((f) => !bridges.some((b) => b.q === f.q && b.r === f.r)).map((f) => tile(f.q, f.r, 'straight', 'river', ['W'], 'E')),
];

const riverByKey = new Map(riverTiles.map((t) => [coordKey(t), t]));
const riverAt = (c: AxialCoord) => riverByKey.get(coordKey(c));
const terrainAt = (c: AxialCoord): Terrain => terrain[coordKey(c)] ?? 'sea';
const isWideRiver = (c: AxialCoord) => {
  const t = riverAt(c);
  return t !== undefined && isWideRiverTile(t, riverAt);
};
const RULES = { land: { grass: 1.0, sand: 1.1, forest: 1.3, mountain: 2.0 }, riverCrossingCost: 8.0 };
/** The context for an army: `friendly` is the wall and bridge owner's, `friend` a friend of that owner, anything else an enemy's. */
const contextFor = (army: 'friendly' | 'friend' | 'enemy'): PathContext => {
  const walker = army === 'friendly' ? OWNER : army === 'friend' ? FRIEND : 'someone-else';
  // A friend's guild is at peace with the owner's: the owner is among its friends (and the wall owner's gates open for it too).
  const friends = new Set(army === 'friend' ? [OWNER] : []);
  return {
    terrainAt,
    isRiver: (c) => riverByKey.has(coordKey(c)),
    isWideRiver,
    rules: RULES,
    hexesPerHour: 1,
    restrictions: {
      ...palisadeRestrictions(wallMap, terrainAt, isWideRiver, walker, friends, (c) => riverByKey.has(coordKey(c))),
      ...bridgeRestrictions(bridgeMap, walker, friends, fordSet),
    },
  };
};

interface CaseInput {
  name: string;
  comment: string;
  from: AxialCoord;
  to: AxialCoord;
  /** Whose army walks: the wall and bridge owner's (default), a friend of that owner's, or an enemy's. Only matters where a wall or bridge stands. */
  army?: 'friendly' | 'friend' | 'enemy';
}
const caseInputs: CaseInput[] = [
  {
    name: 'open_grass_line_along_an_edge_direction_offset_10_minus5',
    comment: 'Same grass patch, endpoints offset (+10, -5): the straight line runs between two hex axes, where the cube lerp lands on .5 rounding ties without the fixed 1e-6 nudge. Both sides must pick the same hexes.',
    from: { q: 205, r: -2 },
    to: { q: 215, r: -7 },
  },
  {
    name: 'open_grass_line_along_an_edge_direction_offset_minus5_10',
    comment: 'Same grass patch, endpoints offset (-5, +10): another between-axis direction, again exactly on the rounding-tie case.',
    from: { q: 215, r: -12 },
    to: { q: 210, r: -2 },
  },
  {
    name: 'open_grass_route_is_straightened_into_one_hex_line',
    comment: 'A 25 x 15 grass patch with off-axis endpoints (24 hexes apart): A* alone would walk an axis leg and a diagonal leg; the route is smoothed to the straight hex line between the endpoints, at the same cost.',
    from: { q: 200, r: 0 },
    to: { q: 224, r: -9 },
  },
  {
    name: 'stream_crossing_no_detour_available',
    comment: 'A single grass corridor with a stream tile in the middle and nothing else reachable (everywhere else is sea): a stream is walkable at a flat 1.0 + 8.0 = 9.0.',
    from: { q: 0, r: 0 },
    to: { q: 2, r: 0 },
  },
  {
    name: 'stream_detour_preferred_over_crossing',
    comment: 'Same stream shape as above, but this time a 2-hex grass detour exists - cheaper than paying the 9.0 crossing, so the router goes around.',
    from: { q: 10, r: 0 },
    to: { q: 12, r: 0 },
  },
  {
    name: 'mountains_are_impassable_so_the_grass_detour_is_taken',
    comment: 'No river involved: the direct 3-hop route crosses two mountain hexes, which a land army cannot enter; the 4-hop all-grass detour (4.0h) is the only route.',
    from: { q: 20, r: 0 },
    to: { q: 23, r: 0 },
  },
  {
    name: 'mountain_with_no_way_round_has_no_route',
    comment: 'One mountain hex between the endpoints and sea everywhere else: impassable, so there is no route.',
    from: { q: 30, r: 0 },
    to: { q: 32, r: 0 },
  },
  {
    name: 'stream_on_a_mountain_costs_a_flat_9',
    comment: 'A stream tile runs over the mountain hex between the endpoints: walkable at a flat 1.0 + 8.0 = 9.0 (not the mountain terrain cost plus 8.0), and it is the only way.',
    from: { q: 40, r: 0 },
    to: { q: 42, r: 0 },
  },
  {
    name: 'wide_river_is_impassable',
    comment: 'A river-width tile (river in, river out) between the endpoints and no way round: a wide river cannot be crossed, so there is no route.',
    from: { q: 50, r: 0 },
    to: { q: 52, r: 0 },
  },
  {
    name: 'river_stream_confluence_is_wide_and_impassable',
    comment: 'A Y where a stream joins a river (two river-width arms, one stream arm) is part of the wide river: no route across it, and the feeders (a river-width tile and a stream) lead nowhere else.',
    from: { q: 60, r: 0 },
    to: { q: 62, r: 0 },
  },
  {
    name: 'wall_with_a_gate_stops_an_enemy',
    comment: 'A wall closed by a mountain at both ends with a gate in the middle (every wall hex, the gate included, blocks an army that is not its owner\'s): no route.',
    from: { q: 71, r: 0 },
    to: { q: 75, r: 0 },
    army: 'enemy',
  },
  {
    name: 'wall_with_a_gate_lets_the_owner_through',
    comment: 'The same wall: the owner\'s army walks through its own gate at the normal terrain cost (four grass steps, 4.0).',
    from: { q: 71, r: 0 },
    to: { q: 75, r: 0 },
    army: 'friendly',
  },
  {
    name: 'wall_without_a_gate_stops_the_owner_too',
    comment: 'A wall with no gate, closed by a mountain at both ends: every wall hex blocks every army, the owner\'s included.',
    from: { q: 81, r: 0 },
    to: { q: 85, r: 0 },
    army: 'friendly',
  },
  {
    name: 'half_open_end_is_crossed_by_an_enemy_at_ground_plus_3',
    comment: 'A wall that stops one hex short of the sea: its land end touches no mountain or wide river, so it is half open and an enemy crosses it at the grass cost 1.0 plus 3.0 = 4.0.',
    from: { q: 91, r: 0 },
    to: { q: 95, r: 0 },
    army: 'enemy',
  },
  {
    name: 'half_open_end_is_crossed_by_the_owner_at_ground_plus_3',
    comment: 'The same half-open end: the owner pays the same 1.0 + 3.0 = 4.0.',
    from: { q: 91, r: 0 },
    to: { q: 95, r: 0 },
    army: 'friendly',
  },
  {
    name: 'sealed_end_beside_a_mountain_blocks',
    comment: 'The same wall with a mountain beside its tip: a sealed end blocks like any wall hex, so there is no route.',
    from: { q: 101, r: 0 },
    to: { q: 105, r: 0 },
    army: 'enemy',
  },
  {
    name: 'bridge_level_1_causeway_crosses_a_wide_river_at_6',
    comment: 'A level-1 bridge (causeway) on the wide river hex between the endpoints and no way round: the river opens for the owner\'s army at 1.0 + 5.0 = 6.0 (HexPathfinder.CausewayCrossingCost), slower than any ground.',
    from: { q: 111, r: 0 },
    to: { q: 113, r: 0 },
  },
  {
    name: 'bridge_level_1_causeway_costs_a_stranger_the_same',
    comment: 'The same causeway for an enemy army: levels 1 to 3 are open to everyone, at the same price.',
    from: { q: 111, r: 0 },
    to: { q: 113, r: 0 },
    army: 'enemy',
  },
  {
    name: 'bridge_level_2_footbridge_crosses_a_wide_river_at_4',
    comment: 'A level-2 bridge (footbridge): 1.0 + 3.0 = 4.0 (HexPathfinder.FootbridgeCrossingCost), quicker than the causeway.',
    from: { q: 121, r: 0 },
    to: { q: 123, r: 0 },
    army: 'enemy',
  },
  {
    name: 'bridge_level_3_kings_bridge_costs_1_5_whatever_the_ground',
    comment: 'A level-3 bridge (king\'s bridge) over forest: the river costs 1.0 + 0.5 = 1.5 (HexPathfinder.KingsBridgeCrossingCost), not the forest\'s 1.3, for an enemy too.',
    from: { q: 131, r: 0 },
    to: { q: 133, r: 0 },
    army: 'enemy',
  },
  {
    name: 'bridge_level_4_guarded_bridge_lets_the_owner_over',
    comment: 'A level-4 bridge (guarded) over sand: its owner\'s army crosses at 1.5 (not the sand\'s 1.1).',
    from: { q: 141, r: 0 },
    to: { q: 143, r: 0 },
    army: 'friendly',
  },
  {
    name: 'bridge_level_4_guarded_bridge_lets_a_friend_over',
    comment: 'The same guarded bridge for an army of a friend of the owner (same guild, or a guild at peace): the same 1.5.',
    from: { q: 141, r: 0 },
    to: { q: 143, r: 0 },
    army: 'friend',
  },
  {
    name: 'bridge_level_4_guarded_bridge_stops_a_stranger',
    comment: 'The same guarded bridge for anyone else: the river stays shut, so there is no route.',
    from: { q: 141, r: 0 },
    to: { q: 143, r: 0 },
    army: 'enemy',
  },
  {
    name: 'bridge_foundation_opens_nothing',
    comment: 'A level-0 bridge (a foundation) is not a bridge yet: the wide river stays shut for its owner too, so there is no route.',
    from: { q: 151, r: 0 },
    to: { q: 153, r: 0 },
    army: 'friendly',
  },
  {
    name: 'ford_crosses_a_wide_river_at_9',
    comment: 'A bear rapids ford on the wide river hex between the endpoints and no way round: every army wades it at the stream price 1.0 + 8.0 = 9.0 (an enemy of any wall owner included), so the two steps (half and half) cost (1.0 + 9.0) / 2 = 5 each: 10.0 in all.',
    from: { q: 231, r: 0 },
    to: { q: 233, r: 0 },
    army: 'enemy',
  },
  {
    name: 'ford_with_a_kings_bridge_costs_the_bridge_price',
    comment: 'The ford hex carries a level-3 king\'s bridge: a standing bridge wins over the ford, so the hex costs 1.0 + 0.5 = 1.5, not 9.0.',
    from: { q: 241, r: 0 },
    to: { q: 243, r: 0 },
    army: 'enemy',
  },
  {
    name: 'ford_with_a_guarded_bridge_stops_a_stranger',
    comment: 'The ford hex carries a level-4 guarded bridge of another owner: the bridge wins over the ford and shuts everyone but its owner and their friends, and no other way over exists, so there is no route.',
    from: { q: 251, r: 0 },
    to: { q: 253, r: 0 },
    army: 'enemy',
  },
  {
    name: 'a_step_is_billed_half_and_half_over_forest',
    comment: 'Grass, forest, grass in a row: each step is half the hex left plus half the hex entered, (1.0 + 1.3) / 2 = 1.15 into the forest and (1.3 + 1.0) / 2 = 1.15 out of it, 2.3 in all.',
    from: { q: 160, r: 0 },
    to: { q: 162, r: 0 },
  },
  {
    name: 'an_army_standing_under_its_own_wall_leaves_at_the_ground_price',
    comment: 'The army starts on a wall hex (a wall built under it; the hex is forest): leaving is never shut by the wall and costs the forest\'s 1.3, so the first step is (1.3 + 1.0) / 2 = 1.15, the second 1.0.',
    from: { q: 173, r: 0 },
    to: { q: 175, r: 0 },
    army: 'friendly',
  },
  {
    name: 'an_army_standing_on_a_burnt_bridge_leaves_at_12',
    comment: 'The army starts on a wide river hex whose bridge is gone (a level-0 foundation is no bridge): leaving it costs 1.0 + 11.0 = 12, so the first step is (12 + 1.0) / 2 = 6.5, the second 1.0.',
    from: { q: 152, r: 0 },
    to: { q: 154, r: 0 },
    army: 'friendly',
  },
];

const findPathCases = caseInputs.map((raw) => {
  const { army = 'friendly', ...c } = raw;
  const ctx = contextFor(army);
  const path = findPath(c.from, c.to, ctx);
  const hours = hoursFrom(c.from, ctx, Number.POSITIVE_INFINITY);
  if (path === null) {
    if (hours.has(coordKey(c.to))) throw new Error(`${c.name}: findPath found no route but hoursFrom reaches the target`);
    return { ...c, army, isLandUnit: true, expectedPath: null, expectedCumulativeHours: null };
  }
  const cumulative = path.map((_, i) => pathCost(path.slice(0, i + 1), ctx));
  if (Math.abs(cumulative.at(-1)! - (hours.get(coordKey(c.to)) ?? NaN)) > 1e-9) throw new Error(`${c.name}: findPath and hoursFrom disagree`);
  return { ...c, army, isLandUnit: true, expectedPath: path.map(({ q, r }) => ({ q, r })), expectedCumulativeHours: cumulative };
});

const rangeInputs = [
  { name: 'ordinary_dispatch_stream_detour_patch', comment: 'origin === home (an ordinary dispatch, not a field order): the reachable set from (10,0) with 6h of food, over the stream-detour patch above.', origin: { q: 10, r: 0 }, hoursOfFood: 6 },
  { name: 'mountain_wall_range', comment: 'Mountains are impassable: from (30,0) with plenty of food only the origin itself is reachable, neither the mountain nor the hex beyond it.', origin: { q: 30, r: 0 }, hoursOfFood: 100 },
  { name: 'stream_on_a_mountain_range', comment: 'A stream over a mountain is walkable at 9.0 each way: from (40,0) with 30h of food the stream hex costs (1.0 + 9.0) / 2 = 5 each way, 10 round trip, and the hex beyond it 14.', origin: { q: 40, r: 0 }, hoursOfFood: 30 },
];
const reachableRangeCases = rangeInputs.map((c) => {
  const range = reachableRange(c.origin, c.origin, c.hoursOfFood, contextFor('friendly'));
  const expectedReachable = [...range.entries()]
    .map(([key, hours]) => {
      const [q, r] = key.split(',').map(Number) as [number, number];
      return { q, r, hours };
    })
    .sort((a, b) => a.q - b.q || a.r - b.r);
  return { ...c, home: c.origin, expectedReachable };
});

const doc = {
  _comment:
    "Issue #159 part B's anti-drift guard, updated for the movement rules (wide rivers and mountains impassable to land armies, a stream - any river tile that is not wide - walkable at a flat 1.0 + RiverCrossingCost = 9.0 whatever terrain it runs over). HexPathfinderGoldenTests.cs (backend) and hexPath.golden.test.ts (frontend) both compute against this fixture using each side's OWN production cost tables and wide-river rule (RiverArms.cs / riverArms.ts, from the full river tiles below), then assert the frozen results. Either side's cost model drifting from the other turns its own suite red, instead of the client's range tint quietly disagreeing with what the server actually paths over. Generated by scripts/regen-goldens/river-pathing-golden.ts from the frontend pathfinder; never hand-edit. walls are the standing palisade hexes (an army with case.army 'friendly' belongs to the wall owner, 'enemy' to anyone else; the default is friendly): every wall hex blocks, a gate passes only its owner's armies, a land end with one wall neighbour that touches no mountain or wide river is half open and costs the ground plus 3.0 (HexPathfinder.HalfOpenEndCost / HALF_OPEN_END_COST). bridges are the bridge hexes (a level-0 foundation opens nothing; the bridges and the walls share one owner, an army with case.army 'friend' belongs to another owner who is that owner's friend): levels 1 and 2 cost 1.0 + 5.0 and 1.0 + 3.0 for every army, levels 3 and 4 cost 1.0 + 0.5 (the ground under the river never sets the price), level 4 for the owner and friends only (HexPathfinder.CausewayCrossingCost / FootbridgeCrossingCost / KingsBridgeCrossingCost, BridgeIndex.cs; bridgeMovement.ts). fords are the bear rapids hexes (wide river hexes walkable at the stream price 1.0 + 8.0 = 9.0 for every army; a standing bridge on a ford hex wins, a guarded one shutting an enemy out). terrain omits sea - any (q, r) not listed is sea (impassable to a land unit). A case with expectedPath null has no route. hexesPerHour/speedFactor are always 1.0 in these cases so every hour figure below is a plain sum of step costs. A step is billed half and half: (leave price of the hex left + enter price of the hex entered) / 2 - the leave price is the enter price, except that a wall built under the army does not shut the hex it stands on and a wide river with no bridge costs 1.0 + 11.0 = 12 to leave (HexPathfinder.BurntBridgeLeaveCost).",
  terrain,
  riverTiles,
  walls: walls.map((w) => ({ q: w.q, r: w.r, gate: w.gate ?? false, owner: OWNER })),
  fords,
  bridges: bridges.map((b) => ({ q: b.q, r: b.r, level: b.level, owner: OWNER })),
  findPathCases,
  reachableRangeCases,
};
writeFileSync(out, JSON.stringify(doc, null, 1) + '\n');
console.log(`wrote ${out} (${findPathCases.length} path cases, ${reachableRangeCases.length} range cases)`);
