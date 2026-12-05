// Shared form state behind LoginView.vue and ReturningLoginPanel.vue: the
// username/password refs plus a thin delegation to the login flow store
// (stores/loginFlow.ts), which owns the whole attempt (login, error mapping,
// busy phases, slow hint). `loginSteps` builds what follows a successful login
// (realm restore, navigation) for every way of logging in: the two forms here
// and the external login's done page (ExternalDoneView.vue).
import { ref } from 'vue';
import { useRouter } from 'vue-router';
import { storeToRefs } from 'pinia';
import { useLoginFlowStore, type LoginSteps } from '../stores/loginFlow';
import { useWorldStore } from '../stores/world';
import { usePlayerStore } from '../stores/player';
import { DEMO_MODE } from '../config';

export function useLoginForm() {
  const world = useWorldStore();
  const player = usePlayerStore();
  const router = useRouter();
  const flow = useLoginFlowStore();
  const { phase, slow, error, credentialsRejected } = storeToRefs(flow);

  const userName = ref('');
  const password = ref('');

  function submit(steps: LoginSteps): Promise<void> {
    return flow.submit(userName.value, password.value, steps);
  }

  // Restore realm after login (player-logout-login-gate): a plain login (no
  // linked world — see LoginView's own `linkedWorldId` branch, which calls
  // `world.joinWorld` directly with a *different* world id than whatever is
  // already loaded) still needs the account's existing realm in the
  // currently-loaded world restored before landing back in the game,
  // otherwise the router guard sees an unfounded player and leaves them on
  // the founding flow even though they own a settlement there already.
  // Demo mode has no backend realm to restore — `world.joinWorld` itself is
  // a no-op there, but skip the call entirely rather than relying on that.
  // Returns whether a restore actually ran.
  async function restoreRealmIfAny(): Promise<boolean> {
    if (!DEMO_MODE && world.worldId) {
      await world.joinWorld(world.worldId);
      return true;
    }
    return false;
  }

  /**
   * What follows a successful login, for every screen and every way of logging in (password form, external provider):
   * restore the account's realm, then navigate. `worldId` is the world the login was started for (joined instead of
   * the loaded one, then on to '/'); otherwise the player goes to `redirect`. `gate` is the landing page's returning-
   * login panel, which already sits on '/': a founded player goes straight to the settlement, one without a realm in
   * this world gets the no-realm notice (flow.noRealm), and a push to '/' from another screen brings them there.
   */
  function loginSteps(target: { worldId: string | null; redirect: string; gate?: boolean }): LoginSteps {
    let restored = false;
    return {
      restore: async () => {
        if (target.worldId) await world.joinWorld(target.worldId);
        else restored = await restoreRealmIfAny();
      },
      done: async () => {
        if (target.worldId) {
          await router.push('/');
        } else if (!target.gate) {
          await router.push(target.redirect);
        } else if (player.hasFoundedSettlement) {
          await router.push({ name: 'settlement' });
        } else {
          if (restored) flow.noRealm = { worldId: world.worldId ?? '', worldName: world.worldName ?? '' };
          if (router.currentRoute.value.path !== '/') await router.push('/');
        }
      },
    };
  }

  return { userName, password, loginSteps, phase, slow, error, credentialsRejected, submit, restoreRealmIfAny };
}
