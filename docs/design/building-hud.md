# Building HUD (settlement view)

- Every own building shows a hex dial with its level. The ring shows the upgrade state: green = can upgrade, red = cannot
  (short of resources, Longhouse cap, missing prerequisite, storage cap), yellow arc = upgrade running (time left inside),
  gold number with a full gold ring = max level.
- When an upgrade's time is up, the dial shows no colour and no number until the new level arrives.
- Only a maxed Longhouse shows the crown.
- The time until a short-of-resources upgrade becomes affordable is a premium feature, in the box and on the ring card. Free accounts see only that
  resources are short.
- While an upgrade of the building waits in the construction queue, the box's upgrade row is about that order: its target
  level and the estimated time until it starts (the queue replayed first in, first out: the slots it needs free and no
  earlier order on its hex unfinished, the waiting orders ahead running their full build time). It does not show the level
  after it.
- The dial scales with the map like the construction dial and sits at the same height above its tile. Zoomed out far
  enough that the construction dial drops its time, a countdown in the dial goes too, but the level (or queue place) stays
  until its own, larger number would be too small to read; from there the dial is empty: ring only, no number, no box.
- Next to the dial a box shows the details. Near zoom: up to three rows (upgrade state, production or Town Square feast,
  garrison troop types, training queue). Mid zoom: two rows.
- An army shows in the building HUD as one line: a dot in the owner's colour, one chip with the count for each unit type (the
  three biggest, then "+n"), and for an own army on the march the time left in gold with the march bar under it. On a hex without
  a building the line is a pill over the army, and on the march the pill moves with it. Armies standing on the same hex share
  one pill. On a building's hex it is the last line of the building's box, and building rows that would make the box taller
  than the dial are left out. At mid zoom the box is one compact row plus the army line. With levels only the pill is the dot
  and the army's total, and an army on a building shows only in the hovered box. With building info off no pills show.
- Bridges get a dial; wall pieces do not.
- The Longhouse drops its production row while troops are garrisoned there.
- Up to three missing prerequisites are listed; from four on, two are listed plus "+n more".
- Overlapping markers stack left to right: the right-most is on top. Hovering or tapping a marker brings it to the front,
  enlarged.
- The building HUD has three modes: levels and details (dial and box), levels only (the dials alone; the hovered or tapped
  marker shows its box) and off. The icon button (on desktop the top icon of the panel icon column at the map's bottom left
  (it moves right of the left panel columns when they reach down to it), on phones at the top left of the map) and H step
  through them in that order and start over; the choice is remembered. Building info starts off; the player switches it on. While building info shows, the building's own dial shows every order on an existing building:
  running upgrade, waiting (`#place`), just clicked (sweep and dots), refused (red flash and cross), raze and the finish
  animation. A construction dial on a hex without a marker (a new build with no building standing yet, a wall) is a dial-only
  marker: just the dial, placed, scaled, hovered, tapped and faded under the ring menu like every marker. With the info off
  every construction dial is a dial-only marker, and the dial-only markers do not depend on the switch. The countdown turns
  yellow in its last minute. Switching the info on or off hands each hex over marker by marker, so a hex always shows exactly
  one dial. A marker showing an order dial (queued, running, …) keeps its dial when the markers show or hide: the dial swaps
  with the dial-only marker at once and only the box folds or unfolds. The map canvas draws no construction dial itself; the
  landing page's live settlement preview shows its dial-only markers too (no building markers there).
- Markers never block the map's wheel and drags. Hovering, clicking or tapping a marker's dial means the marker's own building
  hex (its outline, its ring menu, its quick upgrade), not the hex it is drawn over; while a route is plotted or the send
  picker is open, the pointer stays on the hex under it. The box takes no pointer: hovering, clicking or tapping it reaches
  the hex under it, and while the mouse is on it (off every dial) the box turns see-through (fill about half strength, no
  shadow) and its marker does not count as hovered. A marker grows (at least 1.3x; at the smallest zoom to the size where its
  compact box with text shows) when the mouse is on its dial or its hex, or when a touch taps its dial. The mouse directly on
  a marker's dial wins over the hex under it: only that marker
  grows, and where several overlap the one on top (the hovered one, else the right-most) takes it. The box text stands on its
  own, there are no tooltips on it. While a marker is hovered, the map's tile tooltip does not show.
