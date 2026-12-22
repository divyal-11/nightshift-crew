// Environment and config loader with zero-dependency .env loader
import { loadEnv } from './utils/env-loader.js';
loadEnv();

export const CONFIG = {
  TARGET_REPO_URL: process.env.TARGET_REPO_URL || 'https://github.com/divyal-11/logpulse.git',
  TARGET_SONAR_KEY: process.env.TARGET_SONAR_KEY || 'divyal-11_logpulse',
  SONAR_TOKEN: process.env.SONAR_TOKEN,
  TIRION_BIN: process.env.TIRION_BIN || 'tirion',
  TIRION_MODEL: process.env.TIRION_MODEL,
  TIRION_PROVIDER_PROFILE: process.env.TIRION_PROVIDER_PROFILE,
  INTERVAL_MINUTES: +(process.env.INTERVAL_MINUTES || '35'),
  MAX_ISSUES_PER_SHIFT: +(process.env.MAX_ISSUES_PER_SHIFT || '12'),
  SHIFT_HOURS: +(process.env.SHIFT_HOURS || '6.5'),
  DRY_RUN: /^true$/i.test(process.env.DRY_RUN || ''),
  OMEGA_MODEL: process.env.OMEGA_MODEL || 'google:gemini-3.5-flash-lite',
  WORK_TARGET_REPO: process.env.WORK_TARGET_REPO || './work/target-repo',
};
