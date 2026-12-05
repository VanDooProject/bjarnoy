# Premium-gating UX: deny upfront, not after the click

**Status:** implemented — fight simulator, army field orders, construction queue.

## The problem

Three separate premium-only actions (the fight simulator, waypointed/mid-march army field orders, and
"queue build" when every construction slot is busy) all had the same shape of bug: a non-premium player
could fill in a form, click the action button, and only then learn — via a 403 or a rejection detail
string — that the account isn't premium. The action was never visually distinguished from a free one
beforehand, so the frustration was doing the work and getting blocked, not being told no in advance.

## The rule

Premium supports the game and only adds quality-of-life features.

**Every premium-gated action must be visually distinguished and non-actionable for a non-premium account
before the click, not after.** Concretely:

- The control (button) is disabled, not hidden — hiding it entirely removes the chance to notice premium
  exists at all (`HexTooltip.vue`'s locked scouting stats show the same visual pattern; that lock is shown to everyone and is not a premium feature).
- A lock affordance (icon and/or label change) and a short inline explanation sit next to the disabled
  control, stating what premium would unlock — not just "no".
- The 403/409 rejection path is kept as a defensive fallback for a stale client-side flag (e.g. premium
  revoked mid-session), never as the primary way a player learns about the restriction.

Exception: the realm picker's extended view is not shown locked to free accounts. The premium player docs page presents it instead.

This needs a client-side premium flag to gate on, which didn't exist before this pass:
`UserResponse.IsPremium` (`AuthContracts.cs`) is now sent on `/auth/me`, `/auth/login`, etc., and read via
`useAuthStore().isPremium` (`stores/auth.ts`).

## Where it's applied

| Action | Free case | Premium-only case | Where the gate lives |
| --- | --- | --- | --- |
| Fight simulator (`SimulatorView.vue`) | — (whole feature is premium) | Simulating at all | A "Premium feature" card is shown whenever `!auth.isPremium`, before any request — **advisory only**, the button itself stays clickable (see note below) |
| Army field order, standing (`ArmyPanel.vue` "Move on") | One destination click, no extra stops | Plotting more than one stop | `stores/world.ts`'s `addFieldOrderWaypoint` refuses a second point for a non-premium account, with `fieldOrderDraft.error` explaining why, instead of only failing at Confirm; the drafting form also states the free/premium split upfront; past the order's waypoint cap (5, or 10 with premium) it refuses the same way |
| Army field order, mid-march (`ArmyPanel.vue` "Append goal") | — (redirecting a march in progress is always premium, per `Army.PlanFieldOrder`'s rule table) | Redirecting at all while still travelling | The row's field-order button is disabled (🔒, with a tooltip) for a non-premium account whenever the army hasn't arrived yet — `isFieldOrderMidMarch` in `lib/units/armyDispatch.ts` |
| Send picker, marching army (`SendArmyPicker.vue`, the ring's Send army / Attack / Hunt) | A standing army (any mission, split or whole) and the home garrison of any of the player's realms | Sending an army that is still marching | Its row is dimmed and cannot be selected (🔒, "Premium: redirect while marching") for a non-premium account — the verdict comes from `evaluateSendSources` (`lib/units/sendSources.ts`, via `isFieldOrderMidMarch`), which the army's map marker reads too, so a locked army is not tappable there either; the ring's bubbles are never locked, they only open the picker |
| Construction queue (the ring's Upgrade / build card, `lib/map/ringAvailability.ts`) | A free slot is open, or the account has a non-zero waiting queue | No free slot *and* `maxWaitingOrders === 0` (no waiting queue at all) | `computeAvailability` sets `queue.locked` / state `waiting` when no slot is free and the queue has no room; the ring card (`RingMenu.vue`) lists the reason and shows a "no free slot" badge, and the Upgrade bubble is disabled (`MapView.vue`) |
| Affordable-in time (the ring's Upgrade / build card, `lib/map/ringAvailability.ts`; the building box, `lib/hud/buildingHud.ts`) | "Short of resources" with the missing amounts (the box: a dimmed premium marker) | "Enough in {time}" for a short-of-resources action | `computeAvailability` returns `resourcesReadyInSeconds: null` unless the caller passes `premium` (`useBuildRing` reads `auth.isPremium`), so the card shows the plain "need ..." line; the box shows the time only to premium accounts |
| Quick upgrade (`MapView.vue`, `stores/quickUpgrade.ts`) | Upgrading through the ring's Upgrade bubble | Shift+click and the quick upgrade mode (hold Upgrade) | The Upgrade card shows no hold hint for a free account (a premium account sees "Hold to enable quick upgrade"), and the hovered marker's box a locked "Premium: Shift+click upgrades" line; holding and Shift+click then act like a normal press and click |
| Leaderboard week history (`LeaderboardView.vue`) | The current board only | Stepping back through the last 4 closed weeks (admins: every week) | The ‹ arrow is disabled with a lock and "Premium: the last 4 weeks" for a non-premium account; the directory lists only the weeks the caller may open, and a board request for any other week answers 403 |
| Realm picker details (`SettlementMenu.vue`) | The island list: switch, centre, rename | The detail pane beside the list (desktop) and the realm cards (phone): each realm's coordinates, its Longhouses with their levels, build queue, armies out, garrison; empty build queues marked | No gate in the picker: a free account sees the plain list, with no lock and no hint. The premium player docs page shows what premium adds |

## The one exception: the simulator's flag can't be trusted enough to hard-block

`PremiumUserEndpointFilter` checks `IsPremium` live against the database on every request rather than
a token claim — deliberately, so an admin granting premium takes effect on an already-logged-in
account's very next click, with no re-login needed (`PremiumSimulatorTests` exercises exactly this).
`auth.user`, though, is only ever a login-time snapshot with nothing that refreshes it mid-session. If
`Simulate` were hard-disabled on `!auth.isPremium` the way the other two actions are, a legitimately
just-upgraded account would find its *own stale client flag* permanently blocking the one button that
could still succeed — worse than the original click-then-reject behavior, not better.

So for the simulator specifically, the "Premium feature" card is advisory only: it still tells the
player upfront what a non-premium account should expect, but the button stays clickable, and a
successful response self-heals the stale flag (`auth.user.isPremium = true`) so the notice clears
without a page reload. The other two actions don't have this problem — their gating data
(`world.hud.construction.maxWaitingOrders`, the field order draft's own route) is refreshed by the
same live poll/action flow the rest of the HUD already relies on, not a stale login-time snapshot.

## Why disabled-but-visible over other options considered

- **Hide the control entirely** — loses the upsell moment; a player who never sees the option never
  learns premium would unlock it.
- **Let it fail server-side, improve the error message** — this was the status quo; still costs a round
  trip and reads as "you did something wrong" rather than "this needs premium".
- **Disabled + lock + explanation (chosen)** — visible, honest about the restriction before any wasted
  effort, the same visual pattern as `HexTooltip.vue`'s locked scouting stats (that lock is shown to everyone;
  no premium unlock exists for it).

## Time-limited premium

An account is premium while `IsPremium` (the permanent admin grant) is set or `PremiumUntil` lies in the future
(`UserEntity.IsPremiumAt`). The register quest (`economy.md` section 7) extends `PremiumUntil` by 14 days. The live
checks (`GetIsPremiumAsync`, the settlement's waiting-queue limit, training splits) all go through `IsPremiumAt`, so the
grant and its expiry apply to the next request without a re-login.
