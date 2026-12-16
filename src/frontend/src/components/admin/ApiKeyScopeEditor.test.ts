// @vitest-environment jsdom
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ApiKeyScopeEditor from './ApiKeyScopeEditor.vue';
import type { AdminWorldResponse, ApiKeyFeatureInfo, ApproveApiKeyRequestBody, SaveApiKeyRequest } from '../../api/types';
import { createTestI18n } from '../../test/i18n';
import adminApiKeys from '../../i18n/locales/en/adminApiKeys.json';

const { adminLookupUsers, adminGetUserPermissions } = vi.hoisted(() => ({
  adminLookupUsers: vi.fn(),
  adminGetUserPermissions: vi.fn(),
}));
vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>();
  return { ...actual, api: { adminLookupUsers, adminGetUserPermissions } };
});

/** The effective permissions the server reports for an account: the key editor offers admin rows from these. */
function permissionsOf(userId: string) {
  return userId === 'a1'
    ? { isSysadmin: false, permissions: [{ id: 'admin.users', allWorlds: 'Read', worlds: [] }], groups: [] }
    : { isSysadmin: false, permissions: [], groups: [] };
}

// Real timers here: Vue drops click events stamped earlier than a handler's (fake-clock) attach time.
const sleep = async (ms: number) => {
  await new Promise((r) => setTimeout(r, ms));
  await flushPromises();
};

const global = { plugins: [createTestI18n({ adminApiKeys })] };

const features: ApiKeyFeatureInfo[] = [
  { id: 'settlements', worldScoped: true, admin: false, description: 'Settlements' },
  { id: 'chat', worldScoped: false, admin: false, description: 'Chat' },
  { id: 'admin.users', worldScoped: false, admin: true, description: 'Admin users' },
];
const worlds = [
  { id: 'w1', name: 'Midgard' },
  { id: 'w2', name: 'Asgard' },
] as AdminWorldResponse[];
const admin = { id: 'a1', userName: 'boss' };

function mountEditor(mode: 'key' | 'approve', initial: Record<string, unknown> = {}) {
  return mount(ApiKeyScopeEditor, {
    props: { mode, features, worlds, initial: { owner: admin, ...initial } },
    global,
  });
}

beforeEach(() => {
  setActivePinia(createPinia());
  vi.clearAllMocks();
  adminGetUserPermissions.mockImplementation(async (id: string) => permissionsOf(id));
});

describe('ApiKeyScopeEditor', () => {
  it('emits a SaveApiKeyRequest with only granted features and the picked worlds', async () => {
    const wrapper = mountEditor('key', { expiresAt: '2030-01-01T12:00:00Z' });
    await wrapper.get('[data-testid="editor-name"]').setValue('  debug  ');
    await wrapper.get('[data-testid="feature-settlements-ReadWrite"]').setValue(true);
    await wrapper.get('[data-testid="feature-chat-Read"]').setValue(true);
    await wrapper.get('[data-testid="editor-world-w2"]').setValue(true);
    await wrapper.get('[data-testid="editor-rpm"]').setValue('60');
    await wrapper.get('form').trigger('submit');

    const body = wrapper.emitted('submit')![0][0] as SaveApiKeyRequest;
    expect(body).toMatchObject({
      name: 'debug',
      purpose: null,
      ownerUserId: 'a1',
      features: { settlements: 'ReadWrite', chat: 'Read' },
      allWorlds: false,
      worldIds: ['w2'],
      requestsPerMinute: 60,
    });
    expect(new Date(body.expiresAt).getTime()).toBeGreaterThan(0);
  });

  it('sends no worldIds when all worlds is on', async () => {
    const wrapper = mountEditor('key', { name: 'k', worldIds: ['w1'] });
    await wrapper.get('[data-testid="feature-settlements-Read"]').setValue(true);
    await wrapper.get('[data-testid="editor-all-worlds"]').setValue(true);
    await wrapper.get('form').trigger('submit');
    const body = wrapper.emitted('submit')![0][0] as SaveApiKeyRequest;
    expect(body.allWorlds).toBe(true);
    expect(body.worldIds).toEqual([]);
  });

  it('does not emit without a feature, and without a world for a world-scoped one', async () => {
    const wrapper = mountEditor('key', { name: 'k' });
    await wrapper.get('form').trigger('submit');
    expect(wrapper.emitted('submit')).toBeUndefined();
    await wrapper.get('[data-testid="feature-settlements-Read"]').setValue(true);
    expect(wrapper.get('[data-testid="editor-validation"]').text()).toBe(
      adminApiKeys.editor.errors.worldRequired,
    );
    await wrapper.get('form').trigger('submit');
    expect(wrapper.emitted('submit')).toBeUndefined();
  });

  it('emits the approve body with lifetime and auto-renew overrides', async () => {
    const wrapper = mountEditor('approve', {
      features: { chat: 'Read' },
      lifetimeMinutes: 120,
      requestsPerMinute: 30,
    });
    await wrapper.get('[data-testid="editor-lifetime"]').setValue('45');
    await wrapper.get('[data-testid="editor-auto-renew"]').setValue('600');
    await wrapper.get('form').trigger('submit');
    expect(wrapper.emitted('submit')![0][0]).toEqual({
      ownerUserId: 'a1',
      additionalUserIds: [],
      anonymousAccounts: [],
      ownerCanAct: true,
      features: { chat: 'Read' },
      allWorlds: false,
      worldIds: [],
      lifetimeMinutes: 45,
      requestsPerMinute: 30,
      autoRenewMinutes: 600,
    } satisfies ApproveApiKeyRequestBody);
  });

  it('offers admin rows only up to the owner\'s permissions and drops them when the owner changes', async () => {
    vi.useFakeTimers();
    adminLookupUsers.mockResolvedValue([
      { kind: 'user', settlementId: null, settlementName: null, userId: 'p1', userName: 'player', displayName: null, status: 'active', via: 'jarl', matchedName: 'Ragnvald', worldName: 'Midgard' },
    ]);
    const wrapper = mountEditor('key', { name: 'k', features: { 'admin.users': 'Read' } });
    const row = '[data-testid="feature-admin.users-Read"]';
    await flushPromises();
    expect((wrapper.get(row).element as HTMLInputElement).disabled).toBe(false);
    // The owner holds read only: the write level is not offered.
    expect((wrapper.get('[data-testid="feature-admin.users-ReadWrite"]').element as HTMLInputElement).disabled).toBe(true);

    await wrapper.get('[data-testid="editor-owner-input"]').setValue('ragn');
    await vi.advanceTimersByTimeAsync(300);
    await flushPromises();
    await wrapper.get('[data-testid="editor-owner-pick-p1"]').trigger('mousedown');
    vi.useRealTimers();
    await flushPromises();

    expect((wrapper.get(row).element as HTMLInputElement).disabled).toBe(true);
    await wrapper.get('[data-testid="feature-chat-Read"]').setValue(true);
    await wrapper.get('form').trigger('submit');
    const body = wrapper.emitted('submit')![0][0] as SaveApiKeyRequest;
    expect(body.ownerUserId).toBe('p1');
    expect(body.features).toEqual({ chat: 'Read' });
  });

  it('adds and removes further accounts, never lists the owner there, and submits their ids', async () => {
    adminLookupUsers.mockResolvedValue([
      { kind: 'user', settlementId: null, settlementName: null, userId: 'p1', userName: 'player', displayName: null, status: 'active', via: 'user', matchedName: null, worldName: null },
      { kind: 'user', settlementId: null, settlementName: null, userId: 'p2', userName: 'ally', displayName: null, status: 'active', via: 'user', matchedName: null, worldName: null },
    ]);
    const wrapper = mountEditor('key', { name: 'k', features: { chat: 'Read' } });

    for (const id of ['p1', 'p2']) {
      await wrapper.get('[data-testid="editor-account-input"]').setValue(`user ${id}`);
      await sleep(300);
      await wrapper.get(`[data-testid="editor-account-pick-${id}"]`).trigger('mousedown');
    }
    expect(wrapper.get('[data-testid="editor-accounts"]').text()).toContain('player');
    expect(wrapper.get('[data-testid="editor-accounts"]').text()).toContain('ally');

    await wrapper.get('[data-testid="account-remove-p1"]').trigger('click');
    await wrapper.get('form').trigger('submit');
    const body = wrapper.emitted('submit')![0][0] as SaveApiKeyRequest;
    expect(body.additionalUserIds).toEqual(['p2']);
  });

  it('drops an account from the further list when it becomes the owner', async () => {
    vi.useFakeTimers();
    adminLookupUsers.mockResolvedValue([
      { kind: 'user', settlementId: null, settlementName: null, userId: 'p2', userName: 'ally', displayName: null, status: 'active', via: 'user', matchedName: null, worldName: null },
    ]);
    const wrapper = mountEditor('key', {
      name: 'k',
      features: { chat: 'Read' },
      additionalAccounts: [{ id: 'p2', userName: 'ally' }],
    });
    // The extra account is excluded from its own picker, so make it the owner through the owner picker.
    await wrapper.get('[data-testid="editor-owner-input"]').setValue('ally');
    await vi.advanceTimersByTimeAsync(300);
    await flushPromises();
    await wrapper.get('[data-testid="editor-owner-pick-p2"]').trigger('mousedown');
    vi.useRealTimers();

    await wrapper.get('form').trigger('submit');
    const body = wrapper.emitted('submit')![0][0] as SaveApiKeyRequest;
    expect(body.ownerUserId).toBe('p2');
    expect(body.additionalUserIds).toEqual([]);
  });

  it('adds a player without an account, makes the owner a sponsor and turns admin features off', async () => {
    adminLookupUsers.mockResolvedValue([
      { kind: 'anonymous', userId: null, userName: 'Jarl-aae5', displayName: null, status: null, via: 'jarl', matchedName: 'Jarl-aae5', worldName: 'Midgard', settlementId: 's1', settlementName: 'Hedeby' },
    ]);
    const wrapper = mountEditor('key', { name: 'k', features: { chat: 'Read', 'admin.users': 'Read' } });
    const row = '[data-testid="feature-admin.users-Read"]';
    await flushPromises();
    expect((wrapper.get(row).element as HTMLInputElement).disabled).toBe(false);

    await wrapper.get('[data-testid="editor-owner-input"]').setValue('aae5');
    await sleep(300);
    await wrapper.get('[data-testid="editor-owner-pick-s1"]').trigger('mousedown');

    const chip = wrapper.get('[data-testid="anonymous-s1"]');
    expect(chip.text()).toContain('Jarl-aae5');
    expect(chip.text()).toContain('no account');
    expect(chip.text()).toContain('X-Act-As: jarl:Jarl-aae5');
    expect(wrapper.get('[data-testid="editor-owner"]').text()).toContain('boss');
    expect((wrapper.get(row).element as HTMLInputElement).disabled).toBe(true);

    await wrapper.get('form').trigger('submit');
    const body = wrapper.emitted('submit')![0][0] as SaveApiKeyRequest;
    expect(body.ownerCanAct).toBe(false);
    expect(body.anonymousAccounts).toEqual([{ id: undefined, settlementId: 's1', primary: true }]);
    expect(body.features).toEqual({ chat: 'Read' });
  });

  it('warns about a claimed anonymous account and lets the admin remove it', async () => {
    const wrapper = mountEditor('key', {
      name: 'k',
      features: { chat: 'Read' },
      ownerCanAct: false,
      anonymousAccounts: [{ id: 'g1', label: 'Jarl-aae5', primary: true, claimed: true }],
    });
    expect(wrapper.get('[data-testid="anonymous-g1"]').text()).toContain('registered an account');

    await wrapper.get('[data-testid="anonymous-remove-g1"]').trigger('click');
    await wrapper.get('form').trigger('submit');
    const body = wrapper.emitted('submit')![0][0] as SaveApiKeyRequest;
    expect(body.anonymousAccounts).toEqual([]);
    expect(body.ownerCanAct).toBe(true);
  });
});
