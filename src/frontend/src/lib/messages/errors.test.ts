import { describe, expect, it } from 'vitest';
import { ApiError } from '../../api/client';
import { groupErrorKind, refusedUserIds } from './errors';

describe('group errors', () => {
  it('tells the refusals of the groups endpoint apart by status and by the userIds extension', () => {
    expect(groupErrorKind(new ApiError(403, { title: 'You need to be in a guild to start a group.' }))).toBe('noGuild');
    expect(groupErrorKind(new ApiError(400, { title: 'You can only start a group with members of your guild and of guilds allied to it.', userIds: ['a', 'b'] } as never))).toBe('notAllowed');
    expect(groupErrorKind(new ApiError(400, { title: 'A group needs a name of 1 to 40 characters.' }))).toBe('invalid');
    expect(groupErrorKind(new ApiError(404, { title: 'No such player.' }))).toBe('other');
    expect(groupErrorKind(new Error('offline'))).toBe('other');
  });

  it('reads the refused ids from a 400 only', () => {
    expect(refusedUserIds(new ApiError(400, { userIds: ['a', 'b', 3] } as never))).toEqual(['a', 'b']);
    expect(refusedUserIds(new ApiError(403, { userIds: ['a'] } as never))).toEqual([]);
    expect(refusedUserIds(new ApiError(400, undefined))).toEqual([]);
  });
});
