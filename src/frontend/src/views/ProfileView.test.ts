// @vitest-environment jsdom
import { createPinia, setActivePinia } from 'pinia';
import { flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter } from 'vue-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ProfileView from './ProfileView.vue';
import type { ProfileResponse } from '../api/types';
import { useAuthStore } from '../stores/auth';
import { createTestI18n } from '../test/i18n';
import enProfile from '../i18n/locales/en/profile.json';

// The "Message" link resolves against a real (memory-history) router, as it does in the app.
const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/settlement', component: { template: '<div />' } }] });

function mountProfileView(options: { attachTo?: HTMLElement } = {}) {
  return mount(ProfileView, {
    ...options,
    // The report dialog is teleported to body; stubbed, it renders in place so the wrapper can reach it.
    global: { plugins: [router, createTestI18n({ profile: enProfile })], stubs: { teleport: true } },
  });
}

const { getProfileByName, updateMyBio, reportProfile, openDirectConversation } = vi.hoisted(() => ({
  getProfileByName: vi.fn(),
  updateMyBio: vi.fn(),
  reportProfile: vi.fn(),
  openDirectConversation: vi.fn(),
}));

vi.mock('../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/client')>();
  return {
    ...actual,
    api: { getProfileByName, updateMyBio, reportProfile, openDirectConversation },
  };
});

// The window's query: `?profile=<userName>`.
const routeQuery: { profile?: string | null } = {};

vi.mock('vue-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('vue-router')>();
  return {
    ...actual,
    useRoute: () => ({ query: routeQuery }),
  };
});

const ASCII_ART = '  /\\_/\\\n ( o.o )\n  > ^ <';

function profile(overrides: Partial<ProfileResponse> = {}): ProfileResponse {
  return {
    id: 'user-1',
    userName: 'ragnar',
    displayName: null,
    bio: ASCII_ART,
    createdAt: '2026-01-15T00:00:00Z',
    settlementCount: 3,
    ...overrides,
  };
}

beforeEach(async () => {
  setActivePinia(createPinia());
  vi.clearAllMocks();
  routeQuery.profile = 'ragnar';
  await router.push('/settlement?profile=ragnar');
});

function ownProfileAuth() {
  const auth = useAuthStore();
  auth.user = {
    id: 'user-1',
    userName: 'ragnar',
    permissions: {}, adminWorldIds: {},
    status: 'active',
    displayName: null,
    isPremium: false,
    preferredLocale: null,
  };
  return auth;
}

describe('ProfileView', () => {
  it("opens the direct chat with another player in the Messages window, by the conversation's id", async () => {
    openDirectConversation.mockResolvedValue({ id: 'conv-9' });
    routeQuery.profile = 'floki';
    getProfileByName.mockResolvedValue(profile({ id: 'user-2', userName: 'floki' }));
    useAuthStore().user = {
      id: 'user-1',
      userName: 'ragnar',
      permissions: {}, adminWorldIds: {},
      status: 'active',
      displayName: null,
      isPremium: false,
      preferredLocale: null,
    };

    const wrapper = mountProfileView();
    await flushPromises();

    await wrapper.get('[data-testid="profile-message"]').trigger('click');
    await flushPromises();
    expect(openDirectConversation).toHaveBeenCalledWith('user-2');
    expect(router.currentRoute.value.fullPath).toBe('/settlement?messages=conv-9');
  });

  it('says so on the profile when the chat cannot be opened', async () => {
    routeQuery.profile = 'floki';
    getProfileByName.mockResolvedValue(profile({ id: 'user-2', userName: 'floki' }));
    openDirectConversation.mockRejectedValue(new Error('offline'));
    useAuthStore().user = { id: 'user-1', userName: 'ragnar', permissions: {}, adminWorldIds: {}, status: 'active', displayName: null, isPremium: false, preferredLocale: null };
    const wrapper = mountProfileView();
    await flushPromises();
    await wrapper.get('[data-testid="profile-message"]').trigger('click');
    await flushPromises();
    expect(wrapper.get('[data-testid="profile-message-error"]').text()).toBe('Could not open the chat.');
  });

  it('renders the bio verbatim in a pre block, with joined date and settlement count', async () => {
    getProfileByName.mockResolvedValue(profile());

    const wrapper = mountProfileView();
    await flushPromises();

    // Whitespace/line breaks survive exactly — that's what makes ASCII art work.
    const pre = wrapper.find('pre.bio');
    expect(pre.exists()).toBe(true);
    expect(pre.text()).toBe(ASCII_ART.trim());
    expect(pre.element.textContent).toBe(ASCII_ART);

    expect(wrapper.text()).toContain('Joined');
    expect(wrapper.text()).toContain('Settlements');
    expect(wrapper.text()).toContain('3');
  });

  it('escapes HTML in a bio instead of rendering it', async () => {
    getProfileByName.mockResolvedValue(profile({ bio: '<img src=x onerror=alert(1)>' }));

    const wrapper = mountProfileView();
    await flushPromises();

    // The markup appears as text; no element is created from it.
    expect(wrapper.find('pre.bio').element.textContent).toBe('<img src=x onerror=alert(1)>');
    expect(wrapper.find('pre.bio img').exists()).toBe(false);
  });

  it('lets the owner edit their bio, but shows no report button on their own profile', async () => {
    getProfileByName.mockResolvedValue(profile());
    updateMyBio.mockResolvedValue(profile({ bio: 'new bio' }));

    const auth = useAuthStore();
    auth.user = {
      id: 'user-1',
      userName: 'ragnar',
      permissions: {}, adminWorldIds: {},
      status: 'active',
      displayName: null,
      isPremium: false,
      preferredLocale: null,
    };

    const wrapper = mountProfileView();
    await flushPromises();

    expect(wrapper.findAll('button').some((b) => b.text() === 'Report')).toBe(false);

    const editButton = wrapper.findAll('button').find((b) => b.text() === 'Edit bio')!;
    await editButton.trigger('click');

    await wrapper.find('textarea.bio-editor').setValue('new bio');
    const saveButton = wrapper.findAll('button').find((b) => b.text() === 'Save')!;
    await saveButton.trigger('click');
    await flushPromises();

    expect(updateMyBio).toHaveBeenCalledWith({ bio: 'new bio' });
    expect(wrapper.find('pre.bio').text()).toBe('new bio');
  });

  it('lets a logged-in visitor report the profile with a reason and note', async () => {
    getProfileByName.mockResolvedValue(profile());
    reportProfile.mockResolvedValue({});

    const auth = useAuthStore();
    auth.user = {
      id: 'user-2',
      userName: 'floki',
      permissions: {}, adminWorldIds: {},
      status: 'active',
      displayName: null,
      isPremium: false,
      preferredLocale: null,
    };

    const wrapper = mountProfileView();
    await flushPromises();

    const reportButton = wrapper.findAll('button').find((b) => b.text() === 'Report')!;
    await reportButton.trigger('click');

    await wrapper.find('.report-dialog input').setValue('Offensive bio');
    await wrapper.find('.report-dialog textarea').setValue('The ASCII art is rude.');
    const sendButton = wrapper.findAll('button').find((b) => b.text() === 'Send report')!;
    await sendButton.trigger('click');
    await flushPromises();

    expect(reportProfile).toHaveBeenCalledWith('user-1', {
      reason: 'Offensive bio',
      note: 'The ASCII art is rude.',
    });
    expect(wrapper.text()).toContain('Report sent');
  });

  it('shows no report button to an anonymous visitor', async () => {
    getProfileByName.mockResolvedValue(profile());

    const wrapper = mountProfileView();
    await flushPromises();

    expect(wrapper.findAll('button').some((b) => b.text() === 'Report')).toBe(false);
  });

  it('shows no tabs and no device settings on the own profile (they live in the Settings modal)', async () => {
    getProfileByName.mockResolvedValue(profile());
    ownProfileAuth();

    const wrapper = mountProfileView();
    await flushPromises();

    expect(wrapper.find('[role="tablist"]').exists()).toBe(false);
    expect(wrapper.text()).not.toContain('Building animations');
    expect(wrapper.text()).not.toContain('HUD bar');
    expect(wrapper.find('pre.bio').exists()).toBe(true);
  });
});
