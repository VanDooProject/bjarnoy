# Runes: the midgame

Status: **spec, not built yet**. Settled with the owner in the rune design rounds (Dec 2026). Numbers marked
*starting value* are tuning defaults. Player page: `/docs/runes`. Size-gap protection: `economy.md` §10.

## The loop

1. **Bifröst.** The aurora stands over an island for the lead time before its hörgr wakes. Every player sees it on the map.
2. **The hörgr wakes.** The stone circle lights up and clears the fog around it for every player until its rune is taken.
3. **Take the rune.** An army with an erilaz holds the circle for the take time (*starting value 24 h*). Rival armies can
   fight it there. If the erilaz's army loses, the take starts again from zero for whoever holds the circle next.
4. **Carry it home.** The army carries the rune. An army that beats it takes the rune.
5. **Raise the stone.** The erilaz carves the rune into a runestone inside a guild member's realm. The perk works from then on.
6. **Hold or lose it.** Rams break a runestone like a wall, and the army that breaks it carries the rune off (back to step 4).

A rune whose carrier is destroyed by something that can't carry it (wildlife, jötnar, or an army without an erilaz) goes
back to a sleeping hörgr, and the Bifröst wakes it again later.

## Hörgr

- A new kind of site, not a wildlife camp. Every hörgr holds one rune.
- Placed on free islands first. When there are not enough free islands, on the islands with the most free land.
- A circle sleeps until the Bifröst wakes it. After its rune is taken it is empty until the Bifröst wakes it again.

## Starting the midgame (admin wizard)

The midgame is started per world by an admin, like the endgame, in a wizard that shows the world map with its islands and
suggests values from the world's size (free islands) and an expected player count; every value can be changed by hand:

- **Copies of each rune.** At least 2, because a bindrune uses an extra copy of its partner rune.
- **Bifröst start**, **how often a circle wakes** and **lead time** on the map.

## Erilaz

- Unit trained at the Druid Hut from level 10. Cost about a settler's, weak in a fight, dies with its army like any unit.
- Needed to take a rune and to raise a runestone. Not used up by carving.
- Button: "Take rune" (de: „Rune bergen").

## Runestones

- Owned by the guild of the realm it stands in: it must stand inside a guild member's realm. If the land changes hands,
  the stone goes to the new holder's guild. A stone in a guildless realm works for nobody.
- **One runestone per island**, across all guilds.
- **Size-gap protection never covers runestones.**
- **Rune burden:** each stone the guild holds beyond the first raises every member's troop upkeep by
  2% × (stones − 1)² (*starting value*).

## Sets

- **One rune:** its perk works for the realm its stone stands in.
- **Full ætt (8 runes):** the perks of all 8 count ×2.
- **Full futhark (24 runes), Odin's song:** the guild may strike Utgard's gate while one watchtower still stands.
- Losing one rune of an ætt turns off its ×2 and every bindrune of that ætt until the set is whole again.

## Bindrunes

- A bindrune is a second, real rune raised as a second stone on the same runestone site. The pair decides which bindrune
  it is (table below, either order). The second rune is an extra copy: it counts neither towards the ætt nor the 24.
- It can be raised at any time, but works only while the guild holds the full ætt, and then for every guild member.
- Breaking the site takes two attacks: the first breaks the second stone and carries its rune off, the second breaks
  the runestone.

The bindrunes and their effects below are placeholders until the design is settled.

| Ætt | Bindrune | Runes | Guild-wide effect |
|---|---|---|---|
| Freyr's | Wealth-joy | Fehu + Wunjo | production |
| | Long road | Raidho + Uruz | land armies march faster |
| | Giant-bane | Thurisaz + Uruz | attack against jötnar |
| | Gift | Gebo + Kenaz | cheaper shipping between guildmates |
| Hagal's | Frost-bind | Isa + Nauthiz | enemy armies in your realm slower and costlier to keep |
| | Yew-ward | Algiz + Eihwaz | defence, stronger bowmen |
| | Harvest | Jera + Perthro | food |
| | Hailstorm | Hagalaz + Sowilo | more siege damage |
| Tyr's | Whale path | Laguz + Ehwaz | fleets sail faster |
| | Hearth-ward | Othala + Mannaz | larger hideout, defence at home |
| | Seed | Ingwaz + Berkano | lower renown threshold for settling |
| | Battle-day | Tiwaz + Dagaz | fewer losses in full battles |

## The 24 runes

Placeholders until the perk design is settled. Every perk starts at 5% (*starting value*) until the balancing pass.

| Ætt | Runes and perks |
|---|---|
| Freyr's | Fehu +production · Uruz +land attack · Thurisaz +attack vs jötnar · Ansuz +sight range · Raidho armies march faster · Kenaz faster building · Gebo faster shipping to guildmates · Wunjo +feast renown |
| Hagal's | Hagalaz +siege damage · Nauthiz lower troop upkeep · Isa enemy armies slower in your realm · Jera +food · Eihwaz +bowman defence · Perthro +loot · Algiz +defence · Sowilo faster training |
| Tyr's | Tiwaz fewer losses in full battles · Berkano +renown · Ehwaz armies carry more provisions · Mannaz cheaper units · Laguz fleets sail faster · Ingwaz lower settling threshold · Dagaz towers see armies sooner · Othala larger hideout |

## Odin Statue

Each Odin Statue tracks one rune: where its stone stands, which circle holds it, or which army carries it. What it shows is shared with the
whole guild. For ongoing upkeep it lifts the fog around that stone. A settlement holds one shrine, so tracking all 24
takes 24 settlements with an Odin Statue across the guild.
