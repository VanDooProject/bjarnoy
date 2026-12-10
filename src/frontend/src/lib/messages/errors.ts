import { ApiError } from '../../api/client';

/** What a refused group the server explains: the ids of the players it would not add (`userIds` of the 400 problem). */
export function refusedUserIds(err: unknown): string[] {
  if (!(err instanceof ApiError) || err.status !== 400) return [];
  const ids = (err.problem as { userIds?: unknown } | undefined)?.userIds;
  return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [];
}

export type GroupErrorKind = 'noGuild' | 'notAllowed' | 'invalid' | 'other';

/** Which refusal of `POST /conversations/groups` this is; the UI words each one itself, never with the server's text. */
export function groupErrorKind(err: unknown): GroupErrorKind {
  if (!(err instanceof ApiError)) return 'other';
  if (err.status === 403) return 'noGuild';
  if (err.status === 400) return refusedUserIds(err).length > 0 ? 'notAllowed' : 'invalid';
  return 'other';
}
