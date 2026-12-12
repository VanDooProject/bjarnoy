# Beach camp

Part of [Skirmish](README.md). The base for landing from the sea (see [Conquest from the sea](conquest.md)).

- Camp builders set up the camp. They are trained like settlers (e.g. at the Cart Workshop) and ride on the fleet.
- Building a camp costs resources and takes build time, clearly less than a Longhouse.
- A camp can only go on a sand hex on the shore with no building on it. The buildings next to it don't matter.
- A camp never goes on a river hex, of any width or shape: the river replaces the ground under it, so the sand under a river
  is not a camp site.
- While the camp is built, the troops wait on the camp's hex and the ships wait one hex out on the water.
- Two camp builders are used up setting up the camp. Extra builders stay in the camp as garrison, like every other unit that came
  along.
- A camp may stand inside an enemy realm. It claims only its own hex, there too.
- A camp is a settlement of its own: a one-hex settlement with a stock, garrisons and no production. It follows the rules of a
  settlement with a Longhouse, with two differences: its claim is always its own hex only, and it does not count as a Longhouse
  for building requirements (it is a different building).
- A camp does not count as a settlement for how many settlements your renown allows.
- A camp links with your other settlements like any settlement: when its hex touches one of your realms, it joins that realm
  and shares its stock, and it is shown under that realm's name.
- Destroying the camp ends it, the same way destroying a Longhouse ends a realm.
- Land troops fight from the camp and eat its food. The food comes in with the fleet, and the camp can be supplied again later.
- If the camp is destroyed while troops from it are out, the nearest garrison spot of yours they can reach becomes their new
  home. If they can reach none, they stay where they are until their provisions run out, and then starve.
- An army on its way to a camp when it is destroyed goes on to the camp's hex and stays there, as after a move order.
- A destroyed camp is gone: it claims nothing, holds nothing and is no longer in the settlement list. What its piles held is
  lost, except what the attacker looted.
- A fleet that reaches the camp is garrisoned there like any other troops. It defends the camp and can be sent out again from it.
- The camp can be attacked from land and from sea. If no troops defend it, it can be plundered.
- A camp falls only to an attack that leaves no troops in it while the attacker still has troops left; it needs no
  catapults or rams for that. While troops guard it (its own or a supporting army's, ships included), nothing destroys
  it, not catapults, rams or fire ships. A raid only plunders it.

## Numbers
Starting values, to be tuned.
- Camp builders are trained at the Cart Workshop: 80 wood, 40 brick, 40 food, 20 iron, 12 min each. Their price does not grow
  with the number of settlements.
- A camp is set up with 2 camp builders and one camp cost (200 wood and 100 brick) from the army's loot, and takes 10 min to
  build. Every army that sets out with camp builders, on any mission, takes one camp cost per full set of two builders out of
  the realm's stock into its loot, using its loot capacity (on a fleet, the ships' storage). It can't set out if the realm
  can't pay or the loot doesn't fit. By sea the ships carry the camp materials and only their storage counts, so one Karve or
  Snekkja can't carry a camp cost; two Karves or a Knarr can. The dispatch form shows the materials the dispatch takes and
  blocks Send, with the reason, when the realm can't pay them or the loot capacity can't hold them. If the loot no longer holds a full camp cost when the camp is due (it was plundered), the
  builders can't set up a camp. Materials that are not used go into the camp's piles; an army coming home unloads them into
  the stock like any loot.
- If the fleet is recalled before the camp is built, or the shore is no longer free when it arrives, the camp builders and the
  materials in the loot come home with it into the stock. They are lost only if the ships carrying them sink.
- A camp holds up to 2,000 of each resource: wood, stone, food and iron, each in its own pile. When an army reaches the camp, its
  loot and leftover provisions are deposited into the camp's piles. What does not fit under a pile's limit is wasted. An army
  setting out from the camp refills its provisions to full from the camp's food pile, unless the player sets another amount in the
  dispatch panel.
- When the camp's food runs out, the troops in it starve the same way troops do in a settlement without food.
- A camp has no levels and cannot be upgraded.
- A camp sees as far as a level-1 Longhouse.
- Plundering a camp takes whatever its piles hold, within the plundering army's loot capacity.
