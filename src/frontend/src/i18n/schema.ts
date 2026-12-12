import common from './locales/en/common.json';
import catalogue from './locales/en/catalogue.json';
import landing from './locales/en/landing.json';
import worlds from './locales/en/worlds.json';
import onboarding from './locales/en/onboarding.json';
import quests from './locales/en/quests.json';
import demoModeBadge from './locales/en/demoModeBadge.json';
import login from './locales/en/login.json';
import register from './locales/en/register.json';
import externalLogin from './locales/en/externalLogin.json';
import twoFactor from './locales/en/twoFactor.json';
import accountRestrictedBanner from './locales/en/accountRestrictedBanner.json';
import hud from './locales/en/hud.json';
import apiErrors from './locales/en/apiErrors.json';
import guild from './locales/en/guild.json';
import messages from './locales/en/messages.json';
import profile from './locales/en/profile.json';
import leaderboard from './locales/en/leaderboard.json';
import reports from './locales/en/reports.json';
import simulator from './locales/en/simulator.json';
import docs from './locales/en/docs.json';
import showcase from './locales/en/showcase.json';
import intro from './locales/en/intro.json';
import adminActivityChart from './locales/en/adminActivityChart.json';
import adminActivity from './locales/en/adminActivity.json';
import adminEconomy from './locales/en/adminEconomy.json';
import adminPacingBench from './locales/en/adminPacingBench.json';
import adminIslandLab from './locales/en/adminIslandLab.json';
import adminApiKeys from './locales/en/adminApiKeys.json';
import adminLayout from './locales/en/adminLayout.json';
import adminReports from './locales/en/adminReports.json';
import adminSettlements from './locales/en/adminSettlements.json';
import adminUsers from './locales/en/adminUsers.json';
import adminWorldReseed from './locales/en/adminWorldReseed.json';
import adminWorlds from './locales/en/adminWorlds.json';
import adminWorldReview from './locales/en/adminWorldReview.json';
import armyEditor from './locales/en/armyEditor.json';
import garrisonForm from './locales/en/garrisonForm.json';
import grantResourcesForm from './locales/en/grantResourcesForm.json';
import settlementLayoutEditor from './locales/en/settlementLayoutEditor.json';

// English is the source of truth for keys: every other locale is typed
// against its shape, so a missing/misspelled key is a `vue-tsc -b` error.
// New namespace files get merged in here as their extraction PR lands.
export interface MessageSchema {
  common: typeof common;
  catalogue: typeof catalogue;
  landing: typeof landing;
  worlds: typeof worlds;
  onboarding: typeof onboarding;
  quests: typeof quests;
  demoModeBadge: typeof demoModeBadge;
  login: typeof login;
  register: typeof register;
  externalLogin: typeof externalLogin;
  twoFactor: typeof twoFactor;
  accountRestrictedBanner: typeof accountRestrictedBanner;
  hud: typeof hud;
  apiErrors: typeof apiErrors;
  guild: typeof guild;
  messages: typeof messages;
  profile: typeof profile;
  leaderboard: typeof leaderboard;
  reports: typeof reports;
  simulator: typeof simulator;
  docs: typeof docs;
  showcase: typeof showcase;
  intro: typeof intro;
  // Admin surface (en-only — German is deliberately deferred here; see
  // fallbackLocale in index.ts and the skip clause in src/test/i18n.ts).
  adminActivityChart: typeof adminActivityChart;
  adminActivity: typeof adminActivity;
  adminEconomy: typeof adminEconomy;
  adminPacingBench: typeof adminPacingBench;
  adminIslandLab: typeof adminIslandLab;
  adminApiKeys: typeof adminApiKeys;
  adminLayout: typeof adminLayout;
  adminReports: typeof adminReports;
  adminSettlements: typeof adminSettlements;
  adminUsers: typeof adminUsers;
  adminWorldReseed: typeof adminWorldReseed;
  adminWorlds: typeof adminWorlds;
  adminWorldReview: typeof adminWorldReview;
  armyEditor: typeof armyEditor;
  garrisonForm: typeof garrisonForm;
  grantResourcesForm: typeof grantResourcesForm;
  settlementLayoutEditor: typeof settlementLayoutEditor;
}
