<script setup lang="ts">
// Settings → "Two-factor authentication": turning TOTP on (password if the account has one → QR code and key → code →
// recovery codes, shown once), turning it off and replacing the recovery codes. Only for a logged-in account.
import { computed, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { ApiError } from '../../api/client';
import { useAuthStore } from '../../stores/auth';
import type { TwoFactorSetupResponse, TwoFactorStatusResponse } from '../../api/types';
import type { MessageSchema } from '../../i18n/schema';

type Step = 'idle' | 'password' | 'scan' | 'recovery';

const auth = useAuthStore();
const { t } = useI18n<{ message: MessageSchema }>({ useScope: 'global' });

const status = ref<TwoFactorStatusResponse | null>(null);
// Whether the account has a password decides if setup asks for it; a provider-only account has none.
const hasPassword = ref(false);
const step = ref<Step>('idle');
const busy = ref(false);
const error = ref<string | null>(null);

const password = ref('');
const code = ref('');
const setup = ref<TwoFactorSetupResponse | null>(null);
const qrDataUrl = ref('');
const recoveryCodes = ref<string[]>([]);
const copied = ref(false);
// Which management form is open: turning off or replacing the recovery codes.
const managing = ref<'disable' | 'regenerate' | null>(null);

const recoveryText = computed(() => recoveryCodes.value.join('\n'));

function errorKey(err: unknown): `twoFactor.settings.errors.${string}` {
  if (err instanceof ApiError && err.status === 0) return 'twoFactor.settings.errors.network';
  const known = ['invalidCode', 'invalidPassword', 'tooManyAttempts', 'alreadyEnabled', 'setupRequired', 'notEnabled', 'lastSecondFactor'];
  const problem = err instanceof ApiError ? err.problem?.error : undefined;
  return `twoFactor.settings.errors.${problem && known.includes(problem) ? problem : 'generic'}`;
}

async function load() {
  try {
    const [loaded, links] = await Promise.all([auth.fetchTwoFactorStatus(), auth.fetchExternalLinks()]);
    status.value = loaded;
    hasPassword.value = links.hasPassword;
  } catch (err) {
    error.value = t(errorKey(err));
  }
}
onMounted(load);

async function run(action: () => Promise<void>) {
  if (busy.value) return;
  busy.value = true;
  error.value = null;
  try {
    await action();
  } catch (err) {
    error.value = t(errorKey(err));
  } finally {
    busy.value = false;
  }
}

function reset() {
  step.value = 'idle';
  managing.value = null;
  password.value = '';
  code.value = '';
  setup.value = null;
  qrDataUrl.value = '';
  error.value = null;
}

function startSetup() {
  reset();
  if (hasPassword.value) step.value = 'password';
  else void requestSetup();
}

function requestSetup() {
  return run(async () => {
    setup.value = await auth.setupTwoFactor(hasPassword.value ? password.value : undefined);
    // Loaded when setup starts: most visits to settings never need the QR library.
    const QRCode = (await import('qrcode')).default;
    qrDataUrl.value = await QRCode.toDataURL(setup.value.otpauthUri, { margin: 1, width: 192 });
    password.value = '';
    step.value = 'scan';
  });
}

function confirmSetup() {
  return run(async () => {
    recoveryCodes.value = (await auth.enableTwoFactor(code.value)).recoveryCodes;
    code.value = '';
    setup.value = null;
    qrDataUrl.value = '';
    copied.value = false;
    step.value = 'recovery';
  });
}

async function finishRecovery() {
  recoveryCodes.value = [];
  step.value = 'idle';
  await run(async () => {
    status.value = await auth.fetchTwoFactorStatus();
  });
}

function disable() {
  return run(async () => {
    await auth.disableTwoFactor(code.value);
    reset();
    status.value = await auth.fetchTwoFactorStatus();
  });
}

function regenerate() {
  return run(async () => {
    recoveryCodes.value = (await auth.regenerateRecoveryCodes(code.value)).recoveryCodes;
    reset();
    copied.value = false;
    step.value = 'recovery';
  });
}

function openManage(kind: 'disable' | 'regenerate') {
  reset();
  managing.value = kind;
}

async function copyCodes() {
  try {
    await navigator.clipboard.writeText(recoveryText.value);
    copied.value = true;
  } catch {
    copied.value = false;
  }
}

function downloadCodes() {
  const url = URL.createObjectURL(new Blob([`${recoveryText.value}\n`], { type: 'text/plain' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = t('twoFactor.settings.downloadName');
  link.click();
  // Not at once: some browsers start the download after the click handler returns.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
</script>

<template>
  <section class="two-factor" data-testid="two-factor">
    <h3>{{ t('twoFactor.settings.title') }}</h3>
    <p class="hint">{{ t('twoFactor.settings.hint') }}</p>

    <template v-if="status">
      <!-- Recovery codes: shown once, after turning on or after replacing them. -->
      <div v-if="step === 'recovery'" class="block" data-testid="two-factor-recovery">
        <h4>{{ t('twoFactor.settings.recoveryTitle') }}</h4>
        <p class="hint">{{ t('twoFactor.settings.recoveryHint') }}</p>
        <ul class="codes">
          <li v-for="c in recoveryCodes" :key="c">{{ c }}</li>
        </ul>
        <div class="buttons">
          <button type="button" data-testid="two-factor-copy" @click="copyCodes">
            {{ copied ? t('twoFactor.settings.copied') : t('twoFactor.settings.copy') }}
          </button>
          <button type="button" data-testid="two-factor-download" @click="downloadCodes">
            {{ t('twoFactor.settings.download') }}
          </button>
          <button type="button" class="primary" :disabled="busy" data-testid="two-factor-saved" @click="finishRecovery">
            {{ t('twoFactor.settings.saved') }}
          </button>
        </div>
      </div>

      <!-- Setup, step 2: QR code and key, then the code that proves the app has it. -->
      <form v-else-if="step === 'scan' && setup" class="block" @submit.prevent="confirmSetup">
        <h4>{{ t('twoFactor.settings.scanTitle') }}</h4>
        <img v-if="qrDataUrl" class="qr" :src="qrDataUrl" :alt="t('twoFactor.settings.qrAlt')" width="192" height="192" />
        <span id="two-factor-secret-label" class="label">{{ t('twoFactor.settings.secretLabel') }}</span>
        <code aria-labelledby="two-factor-secret-label" class="secret" data-testid="two-factor-secret">{{ setup.secret }}</code>
        <label for="two-factor-code">{{ t('twoFactor.settings.codeLabel') }}</label>
        <input
          id="two-factor-code"
          v-model="code"
          type="text"
          autocomplete="one-time-code"
          inputmode="numeric"
          pattern="[0-9 ]*"
          maxlength="8"
          required
          data-testid="two-factor-code"
        />
        <div class="buttons">
          <button type="submit" class="primary" :disabled="busy" data-testid="two-factor-confirm">
            {{ t('twoFactor.settings.confirm') }}
          </button>
          <button type="button" :disabled="busy" @click="reset">{{ t('twoFactor.settings.cancel') }}</button>
        </div>
      </form>

      <!-- Setup, step 1 (accounts with a password): the current password. -->
      <form v-else-if="step === 'password'" class="block" @submit.prevent="requestSetup">
        <label for="two-factor-password">{{ t('twoFactor.settings.password') }}</label>
        <input
          id="two-factor-password"
          v-model="password"
          type="password"
          autocomplete="current-password"
          required
          data-testid="two-factor-password"
        />
        <div class="buttons">
          <button type="submit" class="primary" :disabled="busy" data-testid="two-factor-continue">
            {{ t('twoFactor.settings.continue') }}
          </button>
          <button type="button" :disabled="busy" @click="reset">{{ t('twoFactor.settings.cancel') }}</button>
        </div>
      </form>

      <!-- Off. -->
      <div v-else-if="!status.enabled" class="block">
        <p class="state" data-testid="two-factor-status">{{ t('twoFactor.settings.statusOff') }}</p>
        <button type="button" class="primary" :disabled="busy" data-testid="two-factor-enable" @click="startSetup">
          {{ t('twoFactor.settings.enable') }}
        </button>
      </div>

      <!-- On: status, replacing the recovery codes, turning off. -->
      <div v-else class="block">
        <p class="state" data-testid="two-factor-status">{{ t('twoFactor.settings.statusOn') }}</p>
        <p class="hint" data-testid="two-factor-codes-left">
          {{ t('twoFactor.settings.recoveryLeft', { count: status.recoveryCodesLeft }) }}
        </p>

        <form v-if="managing" class="manage" @submit.prevent="managing === 'disable' ? disable() : regenerate()">
          <p class="hint">
            {{ managing === 'disable' ? t('twoFactor.settings.disableHint') : t('twoFactor.settings.regenerateHint') }}
          </p>
          <label for="two-factor-manage-code">{{ t('twoFactor.settings.disableCodeLabel') }}</label>
          <input
            id="two-factor-manage-code"
            v-model="code"
            type="text"
            autocomplete="one-time-code"
            maxlength="16"
            required
            data-testid="two-factor-manage-code"
          />
          <div class="buttons">
            <button type="submit" class="primary" :disabled="busy" data-testid="two-factor-manage-submit">
              {{ managing === 'disable' ? t('twoFactor.settings.disable') : t('twoFactor.settings.regenerate') }}
            </button>
            <button type="button" :disabled="busy" @click="reset">{{ t('twoFactor.settings.cancel') }}</button>
          </div>
        </form>
        <div v-else class="buttons">
          <button type="button" :disabled="busy" data-testid="two-factor-regenerate" @click="openManage('regenerate')">
            {{ t('twoFactor.settings.regenerateTitle') }}
          </button>
          <button type="button" :disabled="busy" data-testid="two-factor-disable" @click="openManage('disable')">
            {{ t('twoFactor.settings.disableTitle') }}
          </button>
        </div>
      </div>
    </template>

    <p v-if="error" class="error" role="alert" data-testid="two-factor-error">{{ error }}</p>
  </section>
</template>

<style scoped>
h3 {
  margin: 0 0 4px;
  font-size: 16px;
}
h4 {
  margin: 0 0 4px;
  font-size: 14px;
}
.hint {
  margin: 0 0 10px;
  font-size: 13px;
  color: var(--muted);
}
.state {
  margin: 0 0 4px;
  font-size: 14px;
}
.block,
.manage {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-width: 320px;
}
.buttons {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 6px;
}
.qr {
  align-self: flex-start;
  background: #fff;
  border-radius: 6px;
}
.secret {
  font-size: 13px;
  letter-spacing: 0.06em;
  overflow-wrap: anywhere;
  user-select: all;
}
.codes {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 4px 12px;
  font-family: monospace;
  font-size: 14px;
}
button {
  background: transparent;
  border: 1px solid var(--panel-border);
  color: var(--text);
  padding: 6px 14px;
  border-radius: 6px;
  cursor: pointer;
  font: inherit;
  font-size: 13px;
  font-weight: 700;
}
button.primary {
  border-color: var(--gold);
}
button:disabled {
  opacity: 0.6;
  cursor: default;
}
label,
.label {
  font-size: 13px;
  color: var(--muted);
}
input {
  background: var(--panel-bg);
  border: 1px solid var(--panel-border);
  border-radius: 8px;
  padding: 8px 10px;
  color: var(--text);
  font: inherit;
}
.error {
  color: var(--rival);
  font-size: 13px;
  margin: 8px 0 0;
}
@media (max-width: 768px), (max-height: 500px) {
  button {
    min-height: 44px;
  }
}
</style>
