import { API_BASE_URL } from '../config';
import { withIslands } from '../lib/islandsQuery';
import { clientFingerprint } from '../lib/clientFingerprint';
import { checkBuildHeader } from '../lib/appUpdate';
import type { InboxKind } from '../lib/units/inbox';
import type {
  ExternalCompleteRequest,
  ExternalCompleteResponse,
  ExternalProviderInfo,
  ExternalLinksResponse,
  TwoFactorRecoveryCodesResponse,
  TwoFactorSetupResponse,
  TwoFactorStatusResponse,
  ExternalStartRequest,
  ExternalStartResponse,
  SetPasswordRequest,
  AcceptTradeOfferRequest,
  ActivitySummaryResponse,
  AdjustGarrisonRequest,
  AdminArmyResponse,
  AdminExternalLoginResponse,
  AdminGroupMemberResponse,
  AdminGroupResponse,
  AdminPermissionInfo,
  AdminRoleAssignmentResponse,
  AdminRoleResponse,
  AdminUnlinkResponse,
  AdminUserPermissionsResponse,
  CreateRoleAssignmentRequest,
  SaveGroupRequest,
  SaveRoleRequest,
  UpdateRoleAssignmentRequest,
  WorldPatternPreviewEntry,
  AdminEditArmyRequest,
  AdminSettlementLayoutResponse,
  AdminUserActivityDetailResponse,
  AdminUserDetailResponse,
  AdminUserLookupResponse,
  AdminUserResponse,
  AdminWorldResponse,
  RuneSettingsSuggestionResponse,
  ApiKeyFeatureInfo,
  ApiKeyRequestResponse,
  ApiKeyResponse,
  ApiKeyTokenResponse,
  ApproveApiKeyRequestBody,
  ArmyResponse,
  BattleReportResponse,
  BuildingDefinitionResponse,
  CancelTradeOfferRequest,
  CompleteQueuesRequest,
  CompleteQueuesResponse,
  CreateGuildPostRequest,
  CreateGuildRequest,
  CreateGuildTopicRequest,
  CreateWorldRequest,
  DispatchArmyRequest,
  FieldBattleReportResponse,
  FieldOrderRequest,
  FogChunksResponse,
  FogOverviewResponse,
  FoundSettlementRequest,
  GrantResourcesRequest,
  GuildBoardTopicResponse,
  GuildMemberResponse,
  GuildCapsResponse,
  GuildResponse,
  GuildTreatyResponse,
  IslandResponse,
  IslandTerrainResponse,
  JoinableWorldResponse,
  LeaderboardBoardResponse,
  PagedAdminActivityUsersResponse,
  LeaderboardCategory,
  LeaderboardDirectoryResponse,
  LeaderboardMeResponse,
  LeaderboardScope,
  WeeklyStatsPageResponse,
  MarkReadResponse,
  ConversationItemResponse,
  ConversationMessageResponse,
  CreateGroupRequest,
  GroupCandidateResponse,
  PagedConversationItemsResponse,
  PagedConversationMessagesResponse,
  ReportAttachmentSummary,
  SendConversationMessageRequest,
  ShareReportRequest,
  SharedReportResponse,
  UnreadCountResponse,
  PagedAdminSettlementsResponse,
  PagedAdminUsersResponse,
  PreviewWorldSeedRequest,
  ReseedWorldRequest,
  ReseedWorldResponse,
  WorldSeedPreviewResponse,
  ReviewWorldSeedsRequest,
  WorldSeedReviewResponse,
  PagedReportsResponse,
  PlaceBuildingRequest,
  AdminPlaceBuildingResponse,
  PlotSuggestionResponse,
  PostTradeOfferRequest,
  ProblemDetails,
  ProfileResponse,
  ProposeTreatyRequest,
  QueueBuildRequest,
  FeastResponse,
  RenownResponse,
  ReportMessageRequest,
  ReportProfileRequest,
  ReportResponse,
  ResolveReportRequest,
  RetargetFoundingRequest,
  SetBuildingLevelRequest,
  SetGuildMemberRoleRequest,
  SetUserPremiumRequest,
  SetUserRenownRequest,
  AdminWorldRenownEntry,
  SetUserExtraQueueSlotsRequest,
  SetUserStatusRequest,
  SetWorldRunStateRequest,
  SettlementResponse,
  TerrainChunkManifestResponse,
  TerrainChunkResponse,
  SettlementViewResponse,
  SettlementSummary,
  RivalBuilding,
  ClaimHoldersResponse,
  OwnBuildOrders,
  ShipmentResponse,
  SimulatorRequest,
  SimulatorResponse,
  TradeAcceptResponse,
  TradeOfferResponse,
  TradeReportResponse,
  TrainUnitsRequest,
  TrainUnitsResponse,
  UnitDefinitionResponse,
  SaveApiKeyRequest,
  UpdateAdminUserRequest,
  UpdateBioRequest,
  UpdateLocaleRequest,
  UpdateWorldSettingsRequest,
  UserResponse,
  WorldMembershipResponse,
  WorldResponse,
  WorldSummaryResponse,
  ArmyReportResponse,
  CampReportResponse,
  CampStateResponse,
  VisibleArmiesResponse,
} from './types';

export class ApiError extends Error {
  status: number;
  problem: ProblemDetails | undefined;
  /** HTTP method of the failed request — lets a load-error UI say *which* call failed. */
  method?: string;
  /** Path (relative to API_BASE_URL) of the failed request. */
  path?: string;

  constructor(status: number, problem: ProblemDetails | undefined, method?: string, path?: string) {
    super(problem?.detail ?? problem?.title ?? `Request failed with status ${status}`);
    this.status = status;
    this.problem = problem;
    this.method = method;
    this.path = path;
  }
}

/**
 * `fetch` rejects (TypeError) when the request never got an HTTP response at
 * all — network down, DNS, CORS. Wrapping that as an `ApiError` with status 0
 * keeps method/path attached, so callers can report it like any other failed
 * call instead of a bare "Failed to fetch".
 */
async function fetchOrThrow(method: string, path: string, init: RequestInit): Promise<Response> {
  try {
    const response = await fetch(`${API_BASE_URL}${path}`, init);
    checkBuildHeader(response.headers.get('X-App-Build'));
    return response;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const wrapped = new ApiError(0, undefined, method, path);
    wrapped.message = `Network error: ${message}`;
    wrapped.cause = err;
    throw wrapped;
  }
}

/**
 * The connection failed or the server had an error, so the request may be repeated as it was: a one-time code sent with
 * it is still good. Any other `ApiError` is the server's verdict on the request itself.
 */
export function isTransientFailure(err: unknown): boolean {
  if (!(err instanceof ApiError)) return true;
  return err.status === 0 || err.status >= 500;
}

/**
 * True for a 404 whose body says the *world itself* doesn't exist — see
 * `WorldEndpoints.WorldNotFoundProblem` — as opposed to a bare 404 for some
 * other reason. A caller can safely drop a stored world id on this signal
 * without risking dropping it over a transient failure.
 */
export function isWorldNotFound(err: unknown): boolean {
  return err instanceof ApiError && err.problem?.error === 'world_not_found';
}

/**
 * True for the 404 of a terrain chunk the world no longer has — see `WorldEndpoints.GetTerrainChunk`: the world was reseeded
 * between reading the chunk manifest and the chunk, so the island list read next to it is stale too.
 */
export function isTerrainChunkNotFound(err: unknown): boolean {
  return err instanceof ApiError && err.problem?.error === 'terrain_chunk_not_found';
}

/**
 * Settlement counterpart to {@link isWorldNotFound} — see
 * `SettlementEndpoints.SettlementNotFoundProblem`.
 */
export function isSettlementNotFound(err: unknown): boolean {
  return err instanceof ApiError && err.problem?.error === 'settlement_not_found';
}

// The auth store wires these three hooks up on import (see `stores/auth.ts`)
// so this module can attach the access token and react to auth failures
// without importing the store directly — a store importing `api` to make
// calls and `api` importing the store back would be circular.
export const authHooks: {
  getAccessToken: () => string | null;
  refreshAccessToken: () => Promise<boolean>;
  onAccountLocked: () => void;
} = {
  getAccessToken: () => null,
  refreshAccessToken: async () => false,
  onAccountLocked: () => {},
};

function ownerHeader(ownerId?: string): HeadersInit | undefined {
  return ownerId ? { 'X-Owner-Id': ownerId } : undefined;
}

/**
 * One call with the credentials of an authenticated request: `init` builds the request from the access token in use. A 401
 * on a call that carried a token means it has expired (they are short-lived by design): the refresh token is tried once
 * and, if that works, the same call is sent exactly once more — never a loop. Returns the final response, whatever its status.
 */
async function fetchAuthenticated(
  method: string,
  path: string,
  init: (accessToken: string | null) => RequestInit,
): Promise<Response> {
  const accessToken = authHooks.getAccessToken();
  const res = await fetchOrThrow(method, path, init(accessToken));
  if (res.status === 401 && accessToken && (await authHooks.refreshAccessToken())) {
    return fetchOrThrow(method, path, init(authHooks.getAccessToken()));
  }
  return res;
}

/** Turns a non-2xx response into the {@link ApiError} every caller gets; a locked account is reported on the way. */
async function throwApiError(res: Response, method: string, path: string): Promise<never> {
  const problem = await res.json().catch(() => undefined);
  if (res.status === 403 && (problem as ProblemDetails | undefined)?.error === 'user_locked') {
    authHooks.onAccountLocked();
  }
  throw new ApiError(res.status, problem, method, path);
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const method = init?.method ?? 'GET';
  const res = await fetchAuthenticated(method, path, (accessToken) => ({
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      ...init?.headers,
    },
  }));

  if (!res.ok) await throwApiError(res, method, path);
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

/**
 * Opens a long-lived GET (the push event stream) with the same credentials and error handling as every other call: the
 * bearer token when there is one, `X-Owner-Id`, the one-shot 401 -> refresh -> retry and the locked-account report.
 * Resolves with the response once its headers arrived; the caller reads `body` itself. A non-2xx answer throws {@link ApiError}.
 */
export async function openStream(path: string, ownerId: string | undefined, signal: AbortSignal): Promise<Response> {
  const res = await fetchAuthenticated('GET', path, (accessToken) => ({
    signal,
    headers: {
      Accept: 'text/event-stream',
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      ...ownerHeader(ownerId),
    },
  }));
  if (!res.ok) await throwApiError(res, 'GET', path);
  return res;
}

/** The inclusive chunk rectangle `GET /worlds/{id}/fog-chunks` takes. */
export interface FogChunkRect {
  cuMin: number;
  cuMax: number;
  cvMin: number;
  cvMax: number;
}

/**
 * Result of a conditional fog fetch (chunks or overview): either the body is
 * unchanged since the `ETag` the caller sent (`notModified`, no body), or the
 * new body plus the `ETag` to send next time.
 */
export type ConditionalFogResult<T> =
  | { notModified: true }
  | { notModified: false; data: T; etag: string | null };

export type FogChunksResult = ConditionalFogResult<FogChunksResponse>;
export type FogOverviewResult = ConditionalFogResult<FogOverviewResponse>;

/**
 * One conditional, owner-proving GET of a fog endpoint (map-fog-v2.md §3).
 * Not `request<T>` because of the 304, which has no body to parse. No
 * 401-refresh retry either: the endpoints don't require a JWT — anonymous play
 * proves ownership via `ownerId` the same way the mutating endpoints do — so
 * there is no access token whose expiry this call needs to react to.
 */
async function requestFogResource<T>(
  path: string,
  ownerId: string,
  etag?: string | null,
): Promise<ConditionalFogResult<T>> {
  const accessToken = authHooks.getAccessToken();
  const res = await fetchOrThrow('GET', path, {
    headers: {
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      ...ownerHeader(ownerId),
      ...(etag ? { 'If-None-Match': etag } : {}),
    },
  });

  if (res.status === 304) return { notModified: true };

  if (!res.ok) {
    const problem = await res.json().catch(() => undefined);
    throw new ApiError(res.status, problem, 'GET', path);
  }

  return { notModified: false, data: (await res.json()) as T, etag: res.headers.get('ETag') };
}

export const api = {
  // External (OAuth) login. `start` sends the bearer when there is one (REQUIRED for intent=link).
  getExternalProviders: () => request<{ providers: ExternalProviderInfo[] }>('/auth/external/providers'),
  startExternalLogin: (provider: string, body: ExternalStartRequest) =>
    request<ExternalStartResponse>(`/auth/external/${encodeURIComponent(provider)}/start`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  // Sends the bearer when logged in: a link-intent completion needs it.
  completeExternalLogin: (body: ExternalCompleteRequest) =>
    request<ExternalCompleteResponse>('/auth/external/complete', { method: 'POST', body: JSON.stringify(body) }),
  getExternalLinks: () => request<ExternalLinksResponse>('/auth/external/links'),
  unlinkExternal: (provider: string) =>
    request<void>(`/auth/external/links/${encodeURIComponent(provider)}`, { method: 'DELETE' }),
  setPassword: (body: SetPasswordRequest) =>
    request<void>('/auth/password', { method: 'POST', body: JSON.stringify(body) }),
  // Two-factor (TOTP) management; the login's own second step is `loginTwoFactor` in stores/auth.ts.
  getTwoFactorStatus: () => request<TwoFactorStatusResponse>('/auth/2fa'),
  setupTwoFactor: (password?: string) =>
    request<TwoFactorSetupResponse>('/auth/2fa/setup', { method: 'POST', body: JSON.stringify({ password }) }),
  // `refreshToken` is this session's own: the server keeps it and revokes the account's other sessions.
  enableTwoFactor: (code: string, refreshToken?: string | null) =>
    request<TwoFactorRecoveryCodesResponse>('/auth/2fa/enable', {
      method: 'POST',
      body: JSON.stringify({ code, refreshToken: refreshToken ?? undefined }),
    }),
  disableTwoFactor: (code: string) =>
    request<void>('/auth/2fa/disable', { method: 'POST', body: JSON.stringify({ code }) }),
  regenerateRecoveryCodes: (code: string) =>
    request<TwoFactorRecoveryCodesResponse>('/auth/2fa/recovery-codes', {
      method: 'POST',
      body: JSON.stringify({ code }),
    }),
  adminGetUserPermissions: (userId: string) =>
    request<AdminUserPermissionsResponse>(`/admin/users/${encodeURIComponent(userId)}/permissions`),
  adminListUserExternalLogins: (userId: string) =>
    request<AdminExternalLoginResponse[]>(`/admin/users/${encodeURIComponent(userId)}/external-logins`),
  adminUnlinkUserExternalLogin: (userId: string, provider: string) =>
    request<AdminUnlinkResponse>(
      `/admin/users/${encodeURIComponent(userId)}/external-logins/${encodeURIComponent(provider)}`,
      { method: 'DELETE' },
    ),
  adminRevokeUserSessions: (userId: string) =>
    request<void>(`/admin/users/${encodeURIComponent(userId)}/sessions/revoke`, { method: 'POST' }),
  adminListPermissions: () => request<AdminPermissionInfo[]>('/admin/permissions'),
  adminListRoles: () => request<AdminRoleResponse[]>('/admin/roles'),
  adminCreateRole: (body: SaveRoleRequest) =>
    request<AdminRoleResponse>('/admin/roles', { method: 'POST', body: JSON.stringify(body) }),
  adminUpdateRole: (roleId: string, body: SaveRoleRequest) =>
    request<AdminRoleResponse>(`/admin/roles/${roleId}`, { method: 'PUT', body: JSON.stringify(body) }),
  adminDeleteRole: (roleId: string) => request<void>(`/admin/roles/${roleId}`, { method: 'DELETE' }),
  adminListGroups: () => request<AdminGroupResponse[]>('/admin/groups'),
  adminCreateGroup: (body: SaveGroupRequest) =>
    request<AdminGroupResponse>('/admin/groups', { method: 'POST', body: JSON.stringify(body) }),
  adminUpdateGroup: (groupId: string, body: SaveGroupRequest) =>
    request<AdminGroupResponse>(`/admin/groups/${groupId}`, { method: 'PUT', body: JSON.stringify(body) }),
  adminDeleteGroup: (groupId: string) => request<void>(`/admin/groups/${groupId}`, { method: 'DELETE' }),
  adminListGroupMembers: (groupId: string) =>
    request<AdminGroupMemberResponse[]>(`/admin/groups/${groupId}/members`),
  adminAddGroupMember: (groupId: string, userId: string) =>
    request<AdminGroupMemberResponse>(`/admin/groups/${groupId}/members`, {
      method: 'POST',
      body: JSON.stringify({ userId }),
    }),
  adminRemoveGroupMember: (groupId: string, userId: string) =>
    request<void>(`/admin/groups/${groupId}/members/${userId}`, { method: 'DELETE' }),
  adminListRoleAssignments: () => request<AdminRoleAssignmentResponse[]>('/admin/role-assignments'),
  adminPreviewWorldPatterns: (patterns: string[], signal?: AbortSignal) =>
    request<WorldPatternPreviewEntry[]>(
      `/admin/role-assignments/preview?${patterns.map((p) => `pattern=${encodeURIComponent(p)}`).join('&')}`,
      { signal },
    ),
  adminCreateRoleAssignment: (body: CreateRoleAssignmentRequest) =>
    request<AdminRoleAssignmentResponse>('/admin/role-assignments', { method: 'POST', body: JSON.stringify(body) }),
  adminUpdateRoleAssignment: (assignmentId: string, body: UpdateRoleAssignmentRequest) =>
    request<AdminRoleAssignmentResponse>(`/admin/role-assignments/${assignmentId}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  adminDeleteRoleAssignment: (assignmentId: string) =>
    request<void>(`/admin/role-assignments/${assignmentId}`, { method: 'DELETE' }),
  adminResetUserTwoFactor: (userId: string) =>
    request<void>(`/admin/users/${encodeURIComponent(userId)}/two-factor/reset`, { method: 'POST' }),
  // World creation is admin-only (POST /api/v1/admin/worlds — see
  // adminCreateWorld below); this listing is the minimal public info a
  // player picks a world from, not the game-client config getWorld returns.
  listWorlds: () => request<WorldSummaryResponse[]>('/worlds'),
  getWorld: (worldId: string) => request<WorldResponse>(`/worlds/${worldId}`),
  // "Join another world": the public world picker — the owner header is
  // optional, unlike getWorldMembership just below. `ownerId` keeps a world
  // closed to new players in the list when the caller already has a
  // settlement there.
  listJoinableWorlds: (ownerId?: string) =>
    request<JoinableWorldResponse[]>('/worlds/joinable', { headers: ownerHeader(ownerId) }),
  // Whether `ownerId` already has a realm in `worldId` — same X-Owner-Id
  // anonymous-play ownership proof as the rest of this file's `ownerHeader`
  // calls (e.g. getFogChunks/getPlotSuggestion below). 400s without it.
  getWorldMembership: (worldId: string, ownerId: string) =>
    request<WorldMembershipResponse>(`/worlds/${worldId}/membership`, { headers: ownerHeader(ownerId) }),
  // The camps of /islands and /camps are cut off to the islands the *caller* has seen, and an account-less player is
  // identified by `X-Owner-Id` alone (CallerRealmResolver): without it the server answers no camps at all.
  // `islandId` narrows to one island; `islands` to a set (`withIslands`), absent reads every island the caller has seen.
  getWorldCamps: (worldId: string, ownerId?: string, islandId?: string, islands?: readonly string[]) =>
    request<CampStateResponse[]>(
      withIslands(`/worlds/${worldId}/camps${islandId ? `?islandId=${encodeURIComponent(islandId)}` : ''}`, islands),
      { headers: ownerHeader(ownerId) },
    ),
  getIslands: (worldId: string, ownerId?: string) =>
    request<IslandResponse[]>(`/worlds/${worldId}/islands`, { headers: ownerHeader(ownerId) }),
  // The river and bog tiles of every island, in island order: the manifest says how many chunks there are, then all chunks are
  // read in parallel. The server sends them gzipped and cached (revalidated by ETag), so a repeat visit costs 304s.
  getTerrainChunks: async (worldId: string): Promise<IslandTerrainResponse[]> => {
    const manifest = await request<TerrainChunkManifestResponse>(`/worlds/${worldId}/terrain-chunks`);
    const chunks = await Promise.all(
      manifest.chunks.map((info) => request<TerrainChunkResponse>(`/worlds/${worldId}/terrain-chunks/${info.index}`)),
    );
    return chunks.flatMap((chunk) => chunk.islands);
  },
  // Every army the caller sees in the world in one read: all their own (settled as of now, like `GET /armies/{id}`), the guests at
  // their settlements and the foreign armies in their sight. An account-less player is identified by `X-Owner-Id` alone.
  getVisibleArmies: (worldId: string, ownerId?: string) =>
    request<VisibleArmiesResponse>(`/worlds/${worldId}/armies`, { headers: ownerHeader(ownerId) }),
  foundSettlement: (worldId: string, body: FoundSettlementRequest) =>
    request<SettlementResponse>(`/worlds/${worldId}/settlements`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  // `ownerId` becomes the `X-Owner-Id` header the backend resolves the
  // caller's realm from (fog-gated: own settlements plus every explored
  // rival) — see CallerRealmResolver/ExploredAreaService. Omitting it (an
  // anonymous caller with no realm at all) just gets an empty list back.
  // `islands` narrows the read to those islands (`withIslands`); absent reads everything the caller has seen.
  listSettlements: (worldId: string, ownerId?: string, islands?: readonly string[]) =>
    request<SettlementSummary[]>(withIslands(`/worlds/${worldId}/settlements`, islands), { headers: ownerHeader(ownerId) }),
  listRivalBuildings: (worldId: string, ownerId?: string, islands?: readonly string[]) =>
    request<RivalBuilding[]>(withIslands(`/worlds/${worldId}/rival-buildings`, islands), { headers: ownerHeader(ownerId) }),
  // `islands` narrows the read to those islands (and the caller's own, which the server always adds); absent reads every island the caller has seen.
  getClaimHolders: (worldId: string, ownerId?: string, islands?: readonly string[]) =>
    request<ClaimHoldersResponse>(withIslands(`/worlds/${worldId}/claim-holders`, islands), { headers: ownerHeader(ownerId) }),
  listOwnBuildOrders: (worldId: string, ownerId?: string) =>
    request<OwnBuildOrders[]>(`/worlds/${worldId}/own-build-orders`, { headers: ownerHeader(ownerId) }),
  listOwnBuildings: (worldId: string, ownerId?: string) =>
    request<RivalBuilding[]>(`/worlds/${worldId}/own-buildings`, { headers: ownerHeader(ownerId) }),
  // `ownerId` becomes the `X-Owner-Id` header the backend's ownership
  // filter reads for an anonymous (unclaimed) settlement — see
  // SettlementOwnershipEndpointFilter. Harmless to omit or send stale for a
  // claimed settlement: the backend only consults it while the settlement
  // is still owned by the anonymous-play system account, and trusts the
  // caller's JWT once it's claimed. Owner-only (403 for anyone else) — use
  // getSettlementView for a rival's settlement.
  getSettlement: (settlementId: string, ownerId?: string) =>
    request<SettlementResponse>(`/settlements/${settlementId}`, { headers: ownerHeader(ownerId) }),
  // The fog-gated counterpart to getSettlement: works for any settlement
  // whose ground `ownerId`'s realm has explored (their own included), but
  // carries only identity/position/buildings — see SettlementViewResponse.
  getSettlementView: (settlementId: string, ownerId?: string) =>
    request<SettlementViewResponse>(`/settlements/${settlementId}/view`, { headers: ownerHeader(ownerId) }),
  queueBuild: (settlementId: string, body: QueueBuildRequest, ownerId?: string) =>
    request<unknown>(`/settlements/${settlementId}/builds`, {
      method: 'POST',
      body: JSON.stringify(body),
      headers: ownerHeader(ownerId),
    }),
  // Razes one level of the building on a hex (docs/design/construction-slots.md, "Razing"): an order like a build, cancellable
  // through cancelBuild. Same ownership proof as queueBuild.
  razeBuilding: (settlementId: string, body: { q: number; r: number }, ownerId?: string) =>
    request<unknown>(`/settlements/${settlementId}/razes`, {
      method: 'POST',
      body: JSON.stringify(body),
      headers: ownerHeader(ownerId),
    }),
  // Refunds the order's cost and, for a brand-new building, clears its
  // level-0 foundation stub (see Settlement.CancelBuild) — same ownership
  // proof as queueBuild.
  cancelBuild: (settlementId: string, orderId: string, ownerId?: string) =>
    request<unknown>(`/settlements/${settlementId}/builds/${orderId}/cancel`, {
      method: 'POST',
      headers: ownerHeader(ownerId),
    }),
  // Cancels any order of a building's training queue; the units not trained yet are refunded at 50 %.
  cancelTraining: (settlementId: string, orderId: string, ownerId?: string) =>
    request<unknown>(`/settlements/${settlementId}/units/${orderId}/cancel`, {
      method: 'POST',
      headers: ownerHeader(ownerId),
    }),
  // Owner-gated like queueBuild — same X-Owner-Id proof for an unclaimed realm.
  postTradeOffer: (settlementId: string, body: PostTradeOfferRequest, ownerId?: string) =>
    request<TradeOfferResponse>(`/settlements/${settlementId}/trade-offers`, {
      method: 'POST',
      body: JSON.stringify(body),
      headers: ownerHeader(ownerId),
    }),
  // Owner-only (403 for anyone else) — see TradeEndpoints.Board's own
  // comment: `ownerId` proves the caller owns the *browsing* settlement,
  // not the offers on the board, which are meant to be visible to any
  // in-range settlement's owner.
  getTradeBoard: (settlementId: string, ownerId?: string) =>
    request<TradeOfferResponse[]>(`/settlements/${settlementId}/trade-offers/board`, {
      headers: ownerHeader(ownerId),
    }),
  getMyTradeOffers: (settlementId: string, ownerId?: string) =>
    request<TradeOfferResponse[]>(`/settlements/${settlementId}/trade-offers/mine`, {
      headers: ownerHeader(ownerId),
    }),
  getShipments: (settlementId: string, ownerId?: string) =>
    request<ShipmentResponse[]>(`/settlements/${settlementId}/shipments`, {
      headers: ownerHeader(ownerId),
    }),
  // Reports belong to the player, not to a settlement: one list per world, across all the player's settlements.
  getWorldTradeReports: (worldId: string, ownerId?: string) =>
    request<TradeReportResponse[]>(`/worlds/${worldId}/trade-reports`, {
      headers: ownerHeader(ownerId),
    }),
  // The acting settlement is in the body and is ownership-checked
  // server-side (RequestSettlementOwnershipEndpointFilter) — an unclaimed
  // realm proves it with X-Owner-Id, a claimed one with the JWT.
  acceptTradeOffer: (offerId: string, body: AcceptTradeOfferRequest, ownerId?: string) =>
    request<TradeAcceptResponse>(`/trade-offers/${offerId}/accept`, {
      method: 'POST',
      body: JSON.stringify(body),
      headers: ownerHeader(ownerId),
    }),
  // The acting settlement is in the body and is ownership-checked
  // server-side (RequestSettlementOwnershipEndpointFilter) — an unclaimed
  // realm proves it with X-Owner-Id, a claimed one with the JWT.
  cancelTradeOffer: (offerId: string, body: CancelTradeOfferRequest, ownerId?: string) =>
    request<TradeOfferResponse>(`/trade-offers/${offerId}/cancel`, {
      method: 'POST',
      body: JSON.stringify(body),
      headers: ownerHeader(ownerId),
    }),
  trainUnits: (settlementId: string, body: TrainUnitsRequest, ownerId?: string) =>
    request<TrainUnitsResponse>(`/settlements/${settlementId}/units`, {
      method: 'POST',
      body: JSON.stringify(body),
      headers: ownerHeader(ownerId),
    }),
  holdFeast: (settlementId: string, ownerId?: string) =>
    request<FeastResponse>(`/settlements/${settlementId}/feast`, {
      method: 'POST',
      body: JSON.stringify({}),
      headers: ownerHeader(ownerId),
    }),
  renameSettlement: (settlementId: string, name: string, ownerId?: string) =>
    request<SettlementResponse>(`/settlements/${settlementId}/name`, {
      method: 'PUT',
      body: JSON.stringify({ name }),
      headers: ownerHeader(ownerId),
    }),
  claimQuest: (settlementId: string, questId: string, ownerId?: string) =>
    request<SettlementResponse>(`/settlements/${settlementId}/quests/${encodeURIComponent(questId)}/claim`, {
      method: 'POST',
      body: JSON.stringify({}),
      headers: ownerHeader(ownerId),
    }),
  listConversations: (params?: { page?: number; pageSize?: number }) => {
    const query = new URLSearchParams();
    if (params?.page) query.set('page', String(params.page));
    if (params?.pageSize) query.set('pageSize', String(params.pageSize));
    const qs = query.toString();
    return request<PagedConversationItemsResponse>(`/conversations${qs ? `?${qs}` : ''}`);
  },
  getConversationsUnreadCount: () => request<UnreadCountResponse>('/conversations/unread-count'),
  openDirectConversation: (userId: string) =>
    request<ConversationItemResponse>('/conversations/direct', { method: 'POST', body: JSON.stringify({ userId }) }),
  /** A new group, or the existing one when the same members already have a group (the server answers 200 then): either way it is the one to open. */
  createGroupConversation: (body: CreateGroupRequest) =>
    request<ConversationItemResponse>('/conversations/groups', { method: 'POST', body: JSON.stringify(body) }),
  /** The players a group may be started with (own guild and allied guilds); 403 when the player is in no guild. */
  getGroupCandidates: () => request<GroupCandidateResponse[]>('/conversations/group-candidates'),
  getConversation: (conversationId: string) => request<ConversationItemResponse>(`/conversations/${conversationId}`),
  leaveConversation: (conversationId: string) =>
    request<void>(`/conversations/${conversationId}/members/me`, { method: 'DELETE' }),
  getConversationMessages: (conversationId: string, params?: { page?: number; pageSize?: number }) => {
    const query = new URLSearchParams();
    if (params?.page) query.set('page', String(params.page));
    if (params?.pageSize) query.set('pageSize', String(params.pageSize));
    const qs = query.toString();
    return request<PagedConversationMessagesResponse>(`/conversations/${conversationId}/messages${qs ? `?${qs}` : ''}`);
  },
  sendConversationMessage: (conversationId: string, body: SendConversationMessageRequest) =>
    request<ConversationMessageResponse>(`/conversations/${conversationId}/messages`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  /** A shared report in full, rendered from the sharer's side (it may be another player's, from another world). */
  getConversationAttachment: (conversationId: string, attachmentId: string) =>
    request<SharedReportResponse>(`/conversations/${conversationId}/attachments/${attachmentId}`),
  /** The cards a message with these reports would show (built by the same server code as the sent message's); nothing is sent. */
  previewSharedReports: (reports: ShareReportRequest[]) =>
    request<ReportAttachmentSummary[]>('/conversations/report-previews', { method: 'POST', body: JSON.stringify({ reports }) }),
  markConversationRead: (conversationId: string) =>
    request<MarkReadResponse>(`/conversations/${conversationId}/read`, { method: 'POST' }),
  reportMessage: (messageId: string, body: ReportMessageRequest) =>
    request<ReportResponse>(`/messages/${messageId}/report`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  // Settlement expansion (issue #55): settler founding convoys ride the
  // same generic army-dispatch endpoints the troop system's backend exposes
  // (dispatchArmy/recallArmy below); only the
  // founding-specific retarget and renown reads are new here.
  retargetFounding: (armyId: string, body: RetargetFoundingRequest) =>
    request<ArmyResponse>(`/armies/${armyId}/retarget-founding`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  getRenown: (worldId: string) => request<RenownResponse>(`/worlds/${worldId}/renown`),
  listMySettlements: (worldId: string) =>
    request<SettlementSummary[]>(`/worlds/${worldId}/settlements/mine`),
  getProfile: (userId: string) => request<ProfileResponse>(`/profiles/${userId}`),
  getProfileByName: (userName: string) =>
    request<ProfileResponse>(`/profiles/by-name/${encodeURIComponent(userName)}`),
  updateMyBio: (body: UpdateBioRequest) =>
    request<ProfileResponse>('/profiles/me/bio', { method: 'PUT', body: JSON.stringify(body) }),
  updateMyLocale: (body: UpdateLocaleRequest) =>
    request<UserResponse>('/profiles/me/locale', { method: 'PUT', body: JSON.stringify(body) }),
  reportProfile: (userId: string, body: ReportProfileRequest) =>
    request<ReportResponse>(`/profiles/${userId}/reports`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  adminListReports: (params?: { status?: string; sourceType?: string; page?: number; pageSize?: number }) => {
    const query = new URLSearchParams();
    if (params?.status) query.set('status', params.status);
    if (params?.sourceType) query.set('sourceType', params.sourceType);
    if (params?.page) query.set('page', String(params.page));
    if (params?.pageSize) query.set('pageSize', String(params.pageSize));
    const qs = query.toString();
    return request<PagedReportsResponse>(`/admin/reports${qs ? `?${qs}` : ''}`);
  },
  adminResolveReport: (reportId: string, body: ResolveReportRequest) =>
    request<ReportResponse>(`/admin/reports/${reportId}/resolve`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  // Public catalogue endpoint — no worldId, since the catalogue is currently
  // the same static data for every world (see `BuildingCatalogue.cs`).
  getBuildingCatalogue: () => request<BuildingDefinitionResponse[]>('/buildings'),
  // Public catalogue endpoint, same reasoning as getBuildingCatalogue above —
  // the unit roster (UnitCatalogue.cs) is static, not per-world data.
  getUnitCatalogue: () => request<UnitDefinitionResponse[]>('/units'),
  adminListWorlds: () => request<AdminWorldResponse[]>('/admin/worlds'),
  adminUpdateWorldSettings: (worldId: string, body: UpdateWorldSettingsRequest) =>
    request<AdminWorldResponse>(`/admin/worlds/${worldId}/settings`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  adminGetRuneSettingsSuggestion: (worldId: string, expectedPlayers: number) =>
    request<RuneSettingsSuggestionResponse>(
      `/admin/worlds/${worldId}/rune-settings/suggestion?expectedPlayers=${encodeURIComponent(String(expectedPlayers))}`,
    ),
  adminSetWorldRunState: (worldId: string, body: SetWorldRunStateRequest) =>
    request<AdminWorldResponse>(`/admin/worlds/${worldId}/run-state`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  // Issue #133. Preview persists nothing; reseed destroys every settlement in
  // the world, which is why its body carries the re-typed world name.
  adminPreviewWorldSeed: (worldId: string, body: PreviewWorldSeedRequest) =>
    request<WorldSeedPreviewResponse>(`/admin/worlds/${worldId}/preview-seed`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  adminReviewWorldSeeds: (worldId: string, body: ReviewWorldSeedsRequest) =>
    request<WorldSeedReviewResponse>(`/admin/worlds/${worldId}/review-seeds`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  adminReseedWorld: (worldId: string, body: ReseedWorldRequest) =>
    request<ReseedWorldResponse>(`/admin/worlds/${worldId}/reseed`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  adminLookupUsers: (q: string, signal?: AbortSignal) =>
    request<AdminUserLookupResponse[]>(`/admin/users/lookup?q=${encodeURIComponent(q)}&limit=10`, { signal }),
  adminListUsers: (params?: { search?: string; status?: string; page?: number; pageSize?: number }) => {
    const query = new URLSearchParams();
    if (params?.search) query.set('search', params.search);
    if (params?.status) query.set('status', params.status);
    if (params?.page) query.set('page', String(params.page));
    if (params?.pageSize) query.set('pageSize', String(params.pageSize));
    const qs = query.toString();
    return request<PagedAdminUsersResponse>(`/admin/users${qs ? `?${qs}` : ''}`);
  },
  adminGetUser: (userId: string) => request<AdminUserDetailResponse>(`/admin/users/${userId}`),
  adminUpdateUser: (userId: string, body: UpdateAdminUserRequest) =>
    request<AdminUserResponse>(`/admin/users/${userId}`, { method: 'PATCH', body: JSON.stringify(body) }),
  adminSetUserStatus: (userId: string, body: SetUserStatusRequest) =>
    request<AdminUserResponse>(`/admin/users/${userId}/status`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  adminSetUserPremium: (userId: string, body: SetUserPremiumRequest) =>
    request<AdminUserResponse>(`/admin/users/${userId}/premium`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  adminListWorldRenown: (worldId: string) =>
    request<AdminWorldRenownEntry[]>(`/admin/worlds/${worldId}/renown`),
  adminSetUserRenown: (userId: string, body: SetUserRenownRequest) =>
    request<AdminUserResponse>(`/admin/users/${userId}/renown`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  adminSetUserExtraQueueSlots: (userId: string, body: SetUserExtraQueueSlotsRequest) =>
    request<AdminUserResponse>(`/admin/users/${userId}/extra-queue-slots`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  adminSearchSettlements: (params?: { worldId?: string; owner?: string; page?: number; pageSize?: number }) => {
    const query = new URLSearchParams();
    if (params?.worldId) query.set('worldId', params.worldId);
    if (params?.owner) query.set('owner', params.owner);
    if (params?.page) query.set('page', String(params.page));
    if (params?.pageSize) query.set('pageSize', String(params.pageSize));
    const qs = query.toString();
    return request<PagedAdminSettlementsResponse>(`/admin/settlements${qs ? `?${qs}` : ''}`);
  },
  adminGetSettlement: (settlementId: string) =>
    request<SettlementResponse>(`/admin/settlements/${settlementId}`),
  adminGrantResources: (settlementId: string, body: GrantResourcesRequest) =>
    request<SettlementResponse>(`/admin/settlements/${settlementId}/resources`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  adminSetBuildingLevel: (settlementId: string, q: number, r: number, body: SetBuildingLevelRequest) =>
    request<SettlementResponse>(`/admin/settlements/${settlementId}/buildings/${q}/${r}/level`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  adminCompleteQueues: (settlementId: string, body: CompleteQueuesRequest = {}) =>
    request<CompleteQueuesResponse>(`/admin/settlements/${settlementId}/queue/complete`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  adminGetSettlementLayout: (settlementId: string) =>
    request<AdminSettlementLayoutResponse>(`/admin/settlements/${settlementId}/layout`),
  adminPlaceBuilding: (settlementId: string, q: number, r: number, body: PlaceBuildingRequest) =>
    request<AdminPlaceBuildingResponse>(`/admin/settlements/${settlementId}/buildings/${q}/${r}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  adminRazeBuilding: (settlementId: string, q: number, r: number) =>
    request<SettlementResponse>(`/admin/settlements/${settlementId}/buildings/${q}/${r}`, {
      method: 'DELETE',
    }),
  adminAdjustGarrison: (settlementId: string, body: AdjustGarrisonRequest) =>
    request<SettlementResponse>(`/admin/settlements/${settlementId}/garrison`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  adminListArmies: (params: { worldId?: string; settlementId?: string }) => {
    const query = new URLSearchParams();
    if (params.worldId) query.set('worldId', params.worldId);
    if (params.settlementId) query.set('settlementId', params.settlementId);
    return request<AdminArmyResponse[]>(`/admin/armies?${query.toString()}`);
  },
  adminEditArmy: (armyId: string, body: AdminEditArmyRequest) =>
    request<AdminArmyResponse>(`/admin/armies/${armyId}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  adminCreateWorld: (body: CreateWorldRequest) =>
    request<AdminWorldResponse>('/admin/worlds', { method: 'POST', body: JSON.stringify(body) }),
  adminGetActivitySummary: (params: { from: string; to: string; bucket?: 'day' | 'hour' }) => {
    const query = new URLSearchParams({ from: params.from, to: params.to });
    if (params.bucket) query.set('bucket', params.bucket);
    return request<ActivitySummaryResponse>(`/admin/activity/summary?${query.toString()}`);
  },
  adminListActivityUsers: (params?: { page?: number; pageSize?: number; sort?: string }) => {
    const query = new URLSearchParams();
    if (params?.page) query.set('page', String(params.page));
    if (params?.pageSize) query.set('pageSize', String(params.pageSize));
    if (params?.sort) query.set('sort', params.sort);
    const qs = query.toString();
    return request<PagedAdminActivityUsersResponse>(`/admin/activity/users${qs ? `?${qs}` : ''}`);
  },
  adminGetUserActivityDetail: (userId: string, params: { from: string; to: string }) => {
    const query = new URLSearchParams({ from: params.from, to: params.to });
    return request<AdminUserActivityDetailResponse>(`/admin/activity/users/${userId}?${query.toString()}`);
  },
  // Debug API keys (docs/tech/api-keys.md). The feature catalogue is public;
  // everything else is admin-only and never callable with a key itself.
  getApiKeyFeatures: () => request<ApiKeyFeatureInfo[]>('/api-keys/features'),
  adminListApiKeys: (includeInactive = false) =>
    request<ApiKeyResponse[]>(`/admin/api-keys?includeInactive=${includeInactive}`),
  adminCreateApiKey: (body: SaveApiKeyRequest) =>
    request<ApiKeyTokenResponse>('/admin/api-keys', { method: 'POST', body: JSON.stringify(body) }),
  adminUpdateApiKey: (id: string, body: SaveApiKeyRequest) =>
    request<ApiKeyResponse>(`/admin/api-keys/${id}`, { method: 'PUT', body: JSON.stringify(body) }),
  adminRecreateApiKey: (id: string) =>
    request<ApiKeyTokenResponse>(`/admin/api-keys/${id}/recreate`, { method: 'POST' }),
  adminRevokeApiKey: (id: string) => request<void>(`/admin/api-keys/${id}/revoke`, { method: 'POST' }),
  adminListApiKeyRequests: (status?: string) =>
    request<ApiKeyRequestResponse[]>(`/admin/api-key-requests${status ? `?status=${encodeURIComponent(status)}` : ''}`),
  adminApproveApiKeyRequest: (id: string, body: ApproveApiKeyRequestBody) =>
    request<ApiKeyRequestResponse>(`/admin/api-key-requests/${id}/approve`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  adminDenyApiKeyRequest: (id: string) =>
    request<ApiKeyRequestResponse>(`/admin/api-key-requests/${id}/deny`, { method: 'POST' }),
  // Plain authenticated user action, not admin-only — see useActivityHeartbeat.
  heartbeat: () => request<void>('/activity/heartbeat', { method: 'POST' }),
  getLeaderboardDirectory: (worldId: string) =>
    request<LeaderboardDirectoryResponse>(`/worlds/${worldId}/leaderboards`),
  getLeaderboardBoard: (
    worldId: string,
    scope: LeaderboardScope,
    category: LeaderboardCategory,
    params?: { periodStart?: string; afterRank?: number; pageSize?: number },
  ) => {
    const query = new URLSearchParams();
    if (params?.periodStart) query.set('periodStart', params.periodStart);
    if (params?.afterRank) query.set('afterRank', String(params.afterRank));
    if (params?.pageSize) query.set('pageSize', String(params.pageSize));
    const qs = query.toString();
    return request<LeaderboardBoardResponse>(
      `/worlds/${worldId}/leaderboards/${scope}/${category}${qs ? `?${qs}` : ''}`,
    );
  },
  getWeeklyStats: (worldId: string, userId: string, params?: { cursor?: string; pageSize?: number }) => {
    const query = new URLSearchParams();
    if (params?.cursor) query.set('cursor', params.cursor);
    if (params?.pageSize) query.set('pageSize', String(params.pageSize));
    const qs = query.toString();
    return request<WeeklyStatsPageResponse>(`/worlds/${worldId}/stats/users/${userId}/weekly${qs ? `?${qs}` : ''}`);
  },
  // Issue #40 phase 2: dispatching/tracking armies. Mirrors ArmyEndpoints.cs's
  // routes exactly (`/settlements/{id}/armies`, `/armies/{id}`, `/armies/{id}/recall`).
  // `ownerId` is the same X-Owner-Id ownership proof queueBuild/trainUnits
  // send — ArmyEndpoints.Dispatch/Recall are gated by
  // SettlementOwnershipEndpointFilter/ArmyOwnershipEndpointFilter too.
  dispatchArmy: (settlementId: string, body: DispatchArmyRequest, ownerId?: string) =>
    request<ArmyResponse>(`/settlements/${settlementId}/armies`, {
      method: 'POST',
      body: JSON.stringify(body),
      headers: ownerHeader(ownerId),
    }),
  recallArmy: (armyId: string, ownerId?: string) =>
    request<ArmyResponse>(`/armies/${armyId}/recall`, { method: 'POST', headers: ownerHeader(ownerId) }),
  // Halts an army on the move: it walks on to the centre of the next hex of its route and stands there (200 -> the halted army).
  haltArmy: (armyId: string, ownerId?: string) =>
    request<ArmyResponse>(`/armies/${armyId}/halt`, { method: 'POST', headers: ownerHeader(ownerId) }),
  // The host's recall of a guest army stationed at its settlement. Mirrors
  // ArmyEndpoints.cs's `/settlements/{id}/guests/{armyId}/send-home`: 204, no
  // body — the guest's full ArmyResponse is owner-only. `ownerId` proves the
  // *host* settlement's ownership.
  sendGuestHome: (settlementId: string, armyId: string, ownerId?: string) =>
    request<void>(`/settlements/${settlementId}/guests/${armyId}/send-home`, {
      method: 'POST',
      headers: ownerHeader(ownerId),
    }),
  // Issue #156 phase 1: sends an army already out in the field onward to a
  // new hex — 'move on' if it's standing, 'append goal' if it's still
  // travelling. Mirrors ArmyEndpoints.cs's `/armies/{id}/orders`.
  fieldOrderArmy: (armyId: string, body: FieldOrderRequest, ownerId?: string) =>
    request<ArmyResponse>(`/armies/${armyId}/orders`, {
      method: 'POST',
      body: JSON.stringify(body),
      headers: ownerHeader(ownerId),
    }),
  // Issue #40 phase 3: battle reports. Mirrors ArmyEndpoints.cs's
  // `/reports/{reportId}` and `/worlds/{worldId}/reports` — the latter is the
  // player's flat newest-first list (one inbox across all their settlements),
  // not paged (BattleReportService has no pagination), so the reports store
  // just holds it as-is. `ownerId` is the caller's client-local id; the
  // backend resolves the player's realm in the world from it (or the JWT), and
  // ReportOwnershipEndpointFilter lets either party of a battle read it.
  getReport: (reportId: string, ownerId?: string) =>
    request<BattleReportResponse>(`/reports/${reportId}`, { headers: ownerHeader(ownerId) }),
  getWorldReports: (worldId: string, ownerId?: string) =>
    request<BattleReportResponse[]>(`/worlds/${worldId}/reports`, { headers: ownerHeader(ownerId) }),
  // Issue #206: field battle reports (in-flight interception). Mirrors
  // ArmyEndpoints.cs's `/field-reports/{reportId}` and
  // `/worlds/{worldId}/field-reports` — same flat, unpaged shape
  // and same either-party `ownerId` rule as the battle-report endpoints above.
  getFieldReport: (reportId: string, ownerId?: string) =>
    request<FieldBattleReportResponse>(`/field-reports/${reportId}`, { headers: ownerHeader(ownerId) }),
  getWorldFieldReports: (worldId: string, ownerId?: string) =>
    request<FieldBattleReportResponse[]>(`/worlds/${worldId}/field-reports`, {
      headers: ownerHeader(ownerId),
    }),
  // Wildlife camp fights (hunt / ambush / tower attack) — `ArmyEndpoints`' camp-report routes.
  getCampReport: (reportId: string, ownerId?: string) =>
    request<CampReportResponse>(`/camp-reports/${reportId}`, { headers: ownerHeader(ownerId) }),
  getWorldCampReports: (worldId: string, ownerId?: string) =>
    request<CampReportResponse[]>(`/worlds/${worldId}/camp-reports`, { headers: ownerHeader(ownerId) }),
  // Army reports (army stuck / army starved) belong to the player: listed per world by the caller's own realm, no settlement id.
  getArmyReport: (reportId: string, ownerId?: string) =>
    request<ArmyReportResponse>(`/army-reports/${reportId}`, { headers: ownerHeader(ownerId) }),
  getWorldArmyReports: (worldId: string, ownerId?: string) =>
    request<ArmyReportResponse[]>(`/worlds/${worldId}/army-reports`, { headers: ownerHeader(ownerId) }),
  // Per-player read state of the report inbox. Mirrors ReportReadEndpoints.cs: marking one report is 204 with no body
  // (404 when the caller is not a party to it), marking all returns how many were newly marked.
  // `keepalive`: the player often reloads or leaves right after opening a report, and a plain fetch is cancelled with
  // the page, which would lose the read state the badge already dropped.
  markReportRead: (worldId: string, kind: InboxKind, reportId: string, ownerId?: string) =>
    request<void>(`/worlds/${worldId}/reports/${kind}/${reportId}/read`, { method: 'POST', keepalive: true, headers: ownerHeader(ownerId) }),
  markAllReportsRead: (worldId: string, ownerId?: string) =>
    request<MarkReadResponse>(`/worlds/${worldId}/reports/read`, { method: 'POST', keepalive: true, headers: ownerHeader(ownerId) }),
  getMyLeaderboardRank: (
    worldId: string,
    scope: LeaderboardScope,
    category: LeaderboardCategory,
    params?: { radius?: number; subjectId?: string },
  ) => {
    const query = new URLSearchParams();
    if (params?.radius) query.set('radius', String(params.radius));
    if (params?.subjectId) query.set('subjectId', params.subjectId);
    const qs = query.toString();
    return request<LeaderboardMeResponse>(
      `/worlds/${worldId}/leaderboards/${scope}/${category}/me${qs ? `?${qs}` : ''}`,
    );
  },
  listWorldGuilds: (worldId: string) => request<GuildResponse[]>(`/worlds/${worldId}/guilds`),
  createGuild: (worldId: string, body: CreateGuildRequest) =>
    request<GuildResponse>(`/worlds/${worldId}/guilds`, { method: 'POST', body: JSON.stringify(body) }),
  getGuild: (guildId: string) => request<GuildResponse>(`/guilds/${guildId}`),
  getGuildCaps: (guildId: string) => request<GuildCapsResponse>(`/guilds/${guildId}/caps`),
  joinGuild: (guildId: string) =>
    request<GuildMemberResponse>(`/guilds/${guildId}/join`, { method: 'POST' }),
  leaveGuild: (guildId: string) => request<unknown>(`/guilds/${guildId}/leave`, { method: 'POST' }),
  kickGuildMember: (guildId: string, userId: string) =>
    request<unknown>(`/guilds/${guildId}/members/${userId}/kick`, { method: 'POST' }),
  setGuildMemberRole: (guildId: string, userId: string, body: SetGuildMemberRoleRequest) =>
    request<GuildMemberResponse>(`/guilds/${guildId}/members/${userId}/role`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  listGuildTopics: (guildId: string) => request<GuildBoardTopicResponse[]>(`/guilds/${guildId}/board/topics`),
  createGuildTopic: (guildId: string, body: CreateGuildTopicRequest) =>
    request<GuildBoardTopicResponse>(`/guilds/${guildId}/board/topics`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  getGuildTopic: (guildId: string, topicId: string) =>
    request<GuildBoardTopicResponse>(`/guilds/${guildId}/board/topics/${topicId}`),
  replyToGuildTopic: (guildId: string, topicId: string, body: CreateGuildPostRequest) =>
    request<unknown>(`/guilds/${guildId}/board/topics/${topicId}/posts`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  listGuildTreaties: (guildId: string) => request<GuildTreatyResponse[]>(`/guilds/${guildId}/treaties`),
  proposeGuildTreaty: (guildId: string, body: ProposeTreatyRequest) =>
    request<GuildTreatyResponse>(`/guilds/${guildId}/treaties`, { method: 'POST', body: JSON.stringify(body) }),
  acceptGuildTreaty: (treatyId: string) =>
    request<GuildTreatyResponse>(`/treaties/${treatyId}/accept`, { method: 'POST' }),
  rejectGuildTreaty: (treatyId: string) =>
    request<GuildTreatyResponse>(`/treaties/${treatyId}/reject`, { method: 'POST' }),
  breakGuildTreaty: (treatyId: string) =>
    request<GuildTreatyResponse>(`/treaties/${treatyId}/break`, { method: 'POST' }),
  // Issue #40 phase 7: the premium fight simulator. `PremiumUserEndpointFilter`
  // returns 401 (unauthenticated) or 403 `{ error: "premium_required" }`
  // (authenticated but not premium) — both surface as an `ApiError` here,
  // same as any other rejection; SimulatorView.vue is what gives the latter
  // its own friendly copy instead of showing raw problem text.
  simulate: (body: SimulatorRequest) =>
    request<SimulatorResponse>('/simulator', { method: 'POST', body: JSON.stringify(body) }),
  // The requesting player's fog-of-war mask for a rectangle of 64x64-texel
  // chunks (map-fog-v2.md §2.2/§3), one batched conditional call per viewport.
  // `ownerId` is required, not optional like the mutating endpoints' —
  // GetWorldFogChunks 400s without it, since there is no "public" fog mask
  // the way there's a public settlement list. Pass the previous response's
  // `etag` for the same rectangle to get a body-less 304 when nothing changed.
  getFogChunks: (worldId: string, ownerId: string, rect: FogChunkRect, etag?: string | null) =>
    requestFogResource<FogChunksResponse>(
      `/worlds/${worldId}/fog-chunks?cuMin=${rect.cuMin}&cuMax=${rect.cuMax}&cvMin=${rect.cvMin}&cvMax=${rect.cvMax}`,
      ownerId,
      etag,
    ),
  // The whole-world coarse fog mask the shader falls back to past the chunk
  // window. Same auth, ownership proof and conditional-GET behaviour as getFogChunks.
  getFogOverview: (worldId: string, ownerId: string, etag?: string | null) =>
    requestFogResource<FogOverviewResponse>(`/worlds/${worldId}/fog-overview`, ownerId, etag),
  // The backend-owned plot suggestion (see PlotReservationService): pinned
  // per `ownerId` across reloads, held with a short exclusive reservation.
  // `ownerId` is required, same reasoning as getFogChunks's own.
  getPlotSuggestion: (worldId: string, ownerId: string) =>
    request<PlotSuggestionResponse>(`/worlds/${worldId}/plot-suggestion`, {
      headers: { ...ownerHeader(ownerId), 'X-Client-Fingerprint': clientFingerprint() },
    }),
  releasePlotSuggestion: (worldId: string, ownerId: string) =>
    request<unknown>(`/worlds/${worldId}/plot-suggestion`, {
      method: 'DELETE',
      headers: ownerHeader(ownerId),
    }),
};
