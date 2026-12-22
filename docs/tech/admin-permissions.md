# Admin permissions: roles, groups and world scope

Who may do what in the admin area. There is no admin flag on an account: an account holds **roles**, directly or through
**groups**, and every admin endpoint checks the caller's effective permission on each request.

## Permissions

The permission ids are the `Admin` entries of the API key feature catalogue (`ApiKeyFeature`), one list for people and for
keys. Each is held at `Read` (GET, HEAD, OPTIONS) or `ReadWrite` (everything else).

| id | world-scoped | covers |
|---|---|---|
| `admin.worlds` | yes | admin worlds; also seeing hidden or not yet provisioned worlds in `GET /worlds` and `/worlds/joinable`, and the leaderboard week history, per world |
| `admin.settlements` | yes | search, grants, layouts, garrisons |
| `admin.armies` | yes | list and edit armies |
| `admin.users` | no | list, look up, read a user, edit the display name |
| `admin.users.moderation` | no | lock, unlock, ban, unban |
| `admin.users.entitlements` | no | premium, extra queue slots, renown |
| `admin.users.security` | no | 2FA reset, list and remove sign-in (SSO) links, end all sessions |
| `admin.reports` | no | chat and profile reports |
| `admin.activity` | no | activity summaries and sessions |
| `admin.apikeys` | no | API keys and key requests (closed to keys) |
| `admin.roles` | no | roles, groups, assignments (closed to keys) |
| `admin.sysadmin` | no | acting on accounts that hold admin permissions (see below); only `ReadWrite` counts (closed to keys) |

An endpoint names its permission with `RequireAdminPermission(...)` (group or endpoint level; the endpoint's own wins, which is
how `status` needs `admin.users.moderation` inside the `admin.users` group). `EndpointAccessPolicyTests` fails for an
`/api/v1/admin/**` endpoint without one. `GET /api/v1/info`, when not public, needs any admin permission.

## Roles

`roles`: name (unique, at most 50), description, `IsSystem`, and a permission map. Seeded by the migration:

- **Sysadmin** (system, locked): every permission at `ReadWrite`, resolved as "all" so a permission added later is covered.
  Cannot be renamed, edited or deleted.
- **Admin**: everything at `ReadWrite` except `admin.apikeys` and `admin.roles`.
- **Moderator**: `admin.users` read, `admin.users.moderation` write, `admin.settlements`, `admin.armies`, `admin.activity` read.
- **Chat moderator**: `admin.reports` write, `admin.users` read, `admin.users.moderation` write.

## Groups, assignments and world scope

A user can be in many groups; a user or group can hold many roles. A **role assignment** gives one role to exactly one user or
one group, once per role and subject (its world list is edited in place), limited to worlds:

- the **world scope** is the listed world ids plus every world whose name matches one of the **world patterns**;
- a pattern is a case-insensitive glob on the world name, `*` for any run of characters and `?` for one character
  (`daily-*`, `Private ?`); nothing else is special (`WorldPattern.Matches`);
- the pattern `*` means all worlds, including worlds created later; there is no separate all-worlds flag. Patterns are matched
  against the current world list on each request, so a world created later that matches is covered at once.

The world limit applies to world-scoped permissions only. A role's other permissions take effect only from an assignment whose
patterns include `*`. A request that names no world (create a world, the settlement search without `worldId`) needs the
permission in all worlds; the admin settlement and army lists take `worldId` for a world-limited holder, and `GET /admin/worlds`
returns just the holder's worlds.

Effective permissions (`AdminPermissionService`): one query for the assignments of the user and of their groups, joined with the
role, plus one read of the world names when an assignment has a pattern other than `*`. Highest level wins per permission and
world. Banned and system accounts hold nothing. Nothing is cached across requests, so a change applies on the next request on
every node.

## Sysadmin invariant

At least one account that can log in (not banned, not a system account) must hold `admin.sysadmin` at `ReadWrite` for all worlds
(the Sysadmin role, or any role carrying it), directly or through a
group. Every change that could remove the last one (deleting or narrowing an assignment, removing a group member, deleting a
group) runs in a transaction under an advisory lock and is rolled back with `409 "At least one sysadmin must remain."`.
`ADMIN_BOOTSTRAP_USERNAME`/`ADMIN_BOOTSTRAP_PASSWORD` create or elevate the bootstrap account to Sysadmin when nobody holds the role.

## Acting on admin accounts

Locking, unlocking, banning, 2FA reset, removing a sign-in link and ending sessions of an account that holds any admin permission
(directly or through a group) need `admin.sysadmin` at `ReadWrite` in all worlds; anyone else gets `403 "Only a sysadmin can act on an account with admin permissions."`
(`SysadminForAdminTargetEndpointFilter`). An account acting on itself is not affected by this rule.

## API keys

A key's `admin.*` features are only as wide as the acting account's permissions: the same filter runs for key requests. Creating
or approving a key checks that the owner holds each requested admin feature. `admin.apikeys`, `admin.roles` and `admin.sysadmin` cannot be given
to a key. See `docs/tech/api-keys.md`.

## HTTP

Access levels are written by name, `"Read"` or `"ReadWrite"` (the `ApiKeyAccess` enum, as in the API key endpoints).

- `GET /auth/me`, login, register, refresh: `permissions: { id: level }` (the all-worlds level, or the highest level held in any
  world for a world-scoped one held only in some worlds) and `adminWorldIds: { id: [worldId] | null }` for world-scoped ones
  (null = all worlds). `role` is gone.
- `GET /admin/permissions`, `GET|POST /admin/roles`, `PUT|DELETE /admin/roles/{id}`, `GET|POST /admin/groups`,
  `PUT|DELETE /admin/groups/{id}`, `GET|POST /admin/groups/{id}/members`, `DELETE /admin/groups/{id}/members/{userId}`,
  `GET|POST /admin/role-assignments`, `PUT|DELETE /admin/role-assignments/{id}`,
  `GET /admin/role-assignments/preview?pattern=...` (worlds the patterns match now): `admin.roles`.
- `GET /admin/users/{id}/permissions` (`admin.users`): the effective permissions and groups of a user.
- `GET /admin/users/{id}/external-logins`, `DELETE /admin/users/{id}/external-logins/{provider}` (also the last login method;
  ends the user's sessions), `POST /admin/users/{id}/sessions/revoke`: `admin.users.security`; the last two are closed to keys.

## Migration

`AddAdminRolesAndGroups` creates the tables, seeds the four roles, gives every former Admin (`users.Role = 1`) a Sysadmin
assignment with the pattern `*`, and drops `users.Role`. Down restores `Role = 1` for direct Sysadmin holders; other roles and
groups are lost with their tables.
