# API keys

API keys let scripts and agents (e.g. a Claude Code session debugging a world)
call the API without a browser session. They are a debug tool: only accounts
holding the `admin.apikeys` permission (write) create keys and approve key
requests, on the admin page *API keys* (`/admin/api-keys`).

## Usage

```bash
curl -H "Authorization: Bearer bjk_…" https://<host>/api/v1/api-keys/self     # what can this key do
curl -H "X-Api-Key: bjk_…"            https://<host>/api/v1/worlds/<worldId>  # alternative header
```

A key acts as its **owner**, a user an admin picks when creating or approving
it: the admin themself, or another account (e.g. a test player), so an agent can
play as that player and pass the settlement/army ownership checks. A key never
grants more than its owner currently has.

A key may also list up to 10 **further accounts** besides the owner (the owner
stays the primary account and the default). A request picks one of them by user
name with the `X-Act-As` header:

```bash
curl -H "Authorization: Bearer bjk_…" -H "X-Act-As: testplayer2" https://<host>/api/v1/auth/me
```

Every request is evaluated as exactly one account, never as a union: the key's
features and worlds are narrowed by that account's rights. An `admin.*` feature
is only as wide as the **acting account's** admin permissions
(`docs/tech/admin-permissions.md`): the same permission filter runs for a key
request, so a key can never do more than its account, and an admin route answers
403 when the key acts as a player. Creating or approving a key checks the owner
against each requested admin feature (level and worlds).
Naming an account the key does not list (or one that does not exist) is a 403;
a banned acting account is a 401, the key's other accounts keep working. A key
counts against the active-key cap of every account it can act as. Recreate and
renewal carry the further accounts over.

### Players without an account

A settlement founded without logging in belongs to the reserved `Abandoned`
system user; its player proves ownership with a client-local id (`X-Owner-Id`).
A key can be granted such a player too, picked by jarl in the admin
autocomplete (the settlement is the handle; the client-local id is stored on the
key and never returned by the API):

```bash
curl -H "Authorization: Bearer bjk_…" -H "X-Act-As: jarl:Jarl-aae5" https://<host>/api/v1/settlements/<id>
```

- The request is evaluated as that player and nobody else: it carries **no user
  id and no role**, whoever owns the key. Everything that needs a signed-in
  account (guilds, chat, profiles, `/auth/me`, every `admin.*` route) answers
  403. Founding with such a key always uses the granted identity.
- **A key request never sends its own `X-Owner-Id`**: the header is ignored for
  keys, so a key only reaches the anonymous settlements an admin granted it.
- Jarl names are not unique. When two granted players share a name, the label
  gets the settlement name added (`Jarl-aae5 (Hedeby)`); the label is what
  follows `jarl:` (case-insensitive).
- If the player later registers an account, the grant stops working (403,
  "claimed") instead of following the claim; an admin adds the new account.
- A key whose accounts are all anonymous has an owner who is only the
  **sponsor** (audit and key cap): "the owner can act as themself" is off, a
  request without `X-Act-As` acts as the default anonymous account, and
  `admin.*` features are not allowed.
- Requests: an `ownerUserName` or `additionalUserNames` hint that is an exact
  jarl or settlement name (`Jarl-a741`) resolves to the one matching account or
  player; several matches are never guessed, the approval form says so.


## Scoping

A key's effective rights are the intersection of:

| Restriction | Effect |
|---|---|
| Owner | banned owner → 401; locked owner → mutating game actions refused (`ActiveUserEndpointFilter`) |
| Features | per feature `None` / `Read` (GET/HEAD/OPTIONS) / `ReadWrite` (also POST/PUT/PATCH/DELETE); missing → 403 |
| Admin features | each `admin.*` feature must be held by the owner at the level asked (world-scoped ones in every world the key covers); on every request the acting account's permissions apply again |
| Worlds | all worlds, or a list; world-scoped features are checked against the world of the request |
| Rate limit | requests per minute per key → 429 with `Retry-After` |
| Expiry | mandatory, at most `ApiKeys:MaxLifetime` |

Keys are checked against the database on every request, so revoking a key or
banning its owner takes effect immediately. A key that fails authentication
(wrong, expired or revoked) is a 401 on every `/api` route, including anonymous
ones, rather than falling back to anonymous access. Under `/api` a key gets 403
on an unknown path too, since the JSON 404 fallback carries no key marker. Requests made with a key do not
count as the owner's activity (`UserActivityEndpointFilter` skips them).

### Features

`GET /api/v1/api-keys/features` lists them (no login needed).

| Feature | Endpoints | World-scoped |
|---|---|---|
| `worlds` | world map, membership, fog, plot suggestion, renown, own settlements | yes |
| `settlements` | founding, settlement reads, builds, units, feast, quests | yes |
| `armies` | armies, orders, battle/field/camp reports | yes |
| `guilds` | guilds, boards, treaties | yes |
| `trade` | trade offers, shipments, trade reports | yes |
| `leaderboards` | leaderboards, weekly stats | yes |
| `chat` | messages | no |
| `profiles` | profiles | no |
| `simulator` | fight simulator | no |
| `admin.worlds` | admin worlds | yes |
| `admin.settlements` | admin settlements | yes |
| `admin.armies` | admin armies | yes |
| `admin.users` | admin users: list, look up, read, display name | no |
| `admin.users.moderation` | lock, unlock, ban, unban | no |
| `admin.users.entitlements` | premium, extra queue slots, renown | no |
| `admin.users.security` | list sign-in links; (not for keys) 2FA reset, remove a link, end sessions | no |
| `admin.reports` | admin player reports | no |
| `admin.activity` | admin activity | no |

`admin.apikeys` (key and key request management) and `admin.roles` (roles, groups,
assignments) are admin permissions but never key features: their endpoints are
closed to keys, and a key cannot be given them.

Every endpoint carries exactly one key marker (a feature, *public*, or
*forbidden*); an endpoint without one is closed to keys, and
`ApiKeyScopePolicyTests` fails the build if a new endpoint forgets it.

- **Public for any key:** `GET /info`, `/buildings`, `/units`, `/auth/me`,
  `/api-keys/features`, `/api-keys/self`, and `POST /api-key-requests/renewal`.
- **Never with a key:** login/register/refresh/logout, the activity heartbeat,
  and all key management and approval endpoints: a key can never create, edit
  or approve keys.

### World scope

For a key limited to some worlds, the world of a world-scoped request comes
from the route (`worldId`, or the world of the `settlementId`, `armyId`,
`guildId`, `treatyId`, `offerId` or report it names), or from a `?worldId=`
query on the endpoints whose handler filters by it (the admin settlement and
army lists, marked `.ApiKeyWorldFromQuery()`); anywhere else the query value
is ignored, so it cannot stand in for a world the endpoint doesn't act on.
A request naming a world outside the list is refused, and so is a
world-scoped request that names no world at all (e.g. the admin settlement
list without `?worldId=`). A resource that does not exist passes through so
the endpoint answers 404 itself.

## Requesting a key (agents)

A tool without a login requests a key and an admin approves it, like a device
login:

```bash
# 1. request: answers with a user code, an approval link and a poll secret
curl -X POST https://<host>/api/v1/api-key-requests -H "Content-Type: application/json" -d '{
  "name": "claude debug world X",
  "purpose": "why the founding on hex (3,-2) fails",
  "description": "Claude Code session for <user>",
  "contextUrl": "https://claude.ai/code/session_…",
  "ownerUserName": "testplayer1",
  "features": { "worlds": "Read", "settlements": "ReadWrite", "admin.settlements": "Read" },
  "allWorlds": false,
  "worldIds": ["<worldId>"],
  "lifetimeMinutes": 60
}'
# 2. show the user code and approvalUrl to an admin; on /admin/api-keys they compare
#    the code, can change owner, further accounts, features, worlds and lifetime, and approve
#    or deny; the same link opens the key later, once the request was collected
# 3. poll every pollIntervalSeconds: 202 pending, 200 with the token (exactly once),
#    403 denied, 410 expired or already picked up
curl -X POST https://<host>/api/v1/api-key-requests/<id>/token -H "Content-Type: application/json" \
  -d '{"pollSecret":"…"}'
```

- `additionalUserNames` (optional list) hints further accounts the key should be able
  to act as; names that do not exist are dropped on approval.
- `ownerUserName` is a hint; the admin decides the owner (default: the
  approving admin). `description` and `contextUrl` (http/https only) are shown
  on the approval page.
- The key is created at pickup and its token is never stored. Requests expire
  after `RequestTimeout` without a decision or pickup.
- An IP can have `MaxOpenRequestsPerIp` open requests, all requesters together
  `MaxOpenRequestsTotal`.

### Polling for approval

`scripts/api-key-poll.sh` wraps the request and the poll, so a session finds out
the moment an admin approves, and the one-time token is never lost or printed:

```bash
# request.json is the body of step 1 above; prints the user code and approvalUrl for the admin
scripts/api-key-poll.sh request <host> request.json
# poll until decided; run it in the background so the session is woken when it exits
scripts/api-key-poll.sh wait <host> request.state.json
# or, for a request made by hand with curl
scripts/api-key-poll.sh wait <host> --id <id> --secret <pollSecret> --out key.token
```

- Exit codes of `wait`: 0 approved (token in the token file, mode 600), 1 denied,
  2 expired or already picked up, 3 timeout (`POLL_TIMEOUT_SECONDS`, default
  3600) or an unexpected answer. Transient errors and 429/5xx keep polling.
- The token endpoint hands the token out **exactly once**. Never poll it by hand
  once the request may be approved, and never pipe its answer through something
  that discards the token: the request is then spent and the admin has to
  approve a new one. Let the script own the poll and read the token from its file.
- Keep the token file and the state file out of the repository (use the session's
  scratchpad). Never print the token, put it in a PR, a comment or a doc.
- `GET /worlds/{id}/camps` only lists camps on islands **the key's owner has
  seen**. A key owned by an admin who never visited the island answers an empty
  list: ask the admin to pick the playing account as owner when approving.

### Renewal

`POST /api/v1/api-key-requests/renewal`, authenticated with the current key,
requests a new key with the same settings and owner (`{"lifetimeMinutes": 60}`
optional). Pick it up the same way; the old key is revoked then. When
approving, the admin can allow renewals without approval for a period
(*auto-renew*): within it renewals are approved right away, and a renewed key
never outlives that period.

## Admin endpoints

| Endpoint | |
|---|---|
| `GET /api/v1/admin/api-keys?includeInactive=` | list |
| `POST /api/v1/admin/api-keys` | create; answers the token once |
| `PUT /api/v1/admin/api-keys/{id}` | edit settings, token unchanged |
| `POST /api/v1/admin/api-keys/{id}/recreate` | revoke and create a new key with the same settings |
| `POST /api/v1/admin/api-keys/{id}/revoke` | revoke |
| `GET /api/v1/admin/api-key-requests` | open requests |
| `POST /api/v1/admin/api-key-requests/{id}/approve` | approve, optionally with changed settings and auto-renew minutes |
| `POST /api/v1/admin/api-key-requests/{id}/deny` | deny |

These need an admin's browser session (JWT); an API key gets 403.

## Token format and storage

`bjk_<keyId>_<secret>`: the 16 hex char key id is used for the lookup, the
256-bit secret is stored only as a SHA-256 hash and shown once. A random
256-bit secret needs no slow hash. `LastUsedAt` is updated at most once a
minute; requests are tagged `bjarnoy.api_key.id`/`.name` in traces.

Opaque keys rather than JWTs: scopes live in the database, so a key can be
revoked or narrowed at any time and owner changes apply instantly, which a
self-contained JWT could only do with a revocation lookup anyway. The
authentication default is a policy scheme that sends `bjk_` tokens and
`X-Api-Key` to the key handler and everything else to JWT bearer.

The rate limiter is in-memory per API instance, which is enough for a debug
tool on a single instance.

## Configuration

| Setting (env var `ApiKeys__…`) | Default |
|---|---|
| `MaxLifetime` | `30.00:00:00` |
| `MinLifetime` | `00:05:00` |
| `DefaultRequestsPerMinute` | `120` |
| `MaxRequestsPerMinute` | `1200` |
| `MaxActiveKeysPerOwner` | `20` |
| `RequestTimeout` | `00:30:00` (key requests: decision and pickup) |
| `MaxOpenRequestsTotal` | `20` |
| `MaxOpenRequestsPerIp` | `5` |
| `PollIntervalSeconds` | `5` |
| `PublicBaseUrl` | unset: the approval link uses the request's scheme and host |
