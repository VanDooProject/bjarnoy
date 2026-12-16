# Quick build

Premium only. Shortcuts for placing buildings faster than going through the ring menu each time.

## Shift: build layer first
- Shift+click on a hex whose ring offers Build opens the ring with Build already open: the build categories are the
  first ring. Back leads to the hex's root ring.
- Shift+click on one of your own buildings still upgrades it (see quick-upgrade.md).

## Build again
- The last building is the one you last ordered from the build ring, in any of your realms. It is kept only while the
  page is open; a reload forgets it.
- Desktop: while Ctrl (Cmd on Mac) is held, the hovered hex shows a ghost of the last building (its art, faded) and an
  outline: green where it can go, red ghost where it can't. The hex tooltip shows its cost and build time. A click
  places it there.
- Build mode: hold a building's bubble in the build ring. A ring fills around it; when it closes, the mode is on and the
  ring closes. Letting go earlier is a normal build. While on, each tap on a hex places that building. It turns off the
  same ways quick upgrade mode does.
- A hex the building cannot be placed on sends nothing and shows the reason; the ghost shakes.

## Wall painting
- Desktop only.
- Works only while the Palisade is the building in hand: the last building ordered, or picked with Ctrl+click (Cmd on
  Mac) or Shift+click on the Palisade bubble in the build ring (that pick orders nothing and closes the ring).
- After a Shift+click pick, Shift works like Ctrl until it is let go: the Palisade ghost follows the pointer, a click
  builds it, a drag lays a wall. Without that pick, Shift keeps its own meaning (ring on Build, quick upgrade) and lays
  no wall.
- Ctrl+drag (Cmd on Mac), or Shift+drag right after a Shift+click pick, from a hex lays a wall from that hex to the hex under the pointer: one straight line when
  both lie on a straight line of the hex grid, else two straight lines joined by one wide bend. The first straight runs
  in the direction the drag first moved; the second ends under the pointer.
- While dragging, each hex of the line shows a Palisade ghost: green where it can go, red where not. The walls' rules
  (no branching) count the hexes already in the line as wall. A red hex is left out of the order; the line goes on
  after it.
- The line stops growing at the first hex the stock can no longer pay for (all line hexes added up), or the queue has
  no room left for; its ghost stays red.
- On release a confirm dialog shows the number of wall hexes and the full cost. Confirm orders every green hex;
  Cancel or Esc orders nothing.
- Without the Palisade in hand, Ctrl+drag pans the map like a plain drag; so does Shift+drag without a Shift+click pick.
