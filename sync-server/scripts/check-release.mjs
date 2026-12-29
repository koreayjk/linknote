import test from 'node:test';
import assert from 'node:assert/strict';
import { remoteConfig, preflight } from './release.mjs';
const env = {
  STAGING_D1_DATABASE_ID: '11111111-1111-4111-8111-111111111111',
  PRODUCTION_D1_DATABASE_ID: '22222222-2222-4222-8222-222222222222',
  STAGING_LOGIN_MAILER: 'mail-stage',
  PRODUCTION_LOGIN_MAILER: 'mail-live',
};
test('requires explicit environment, D1 ID and mailer', () => {
  assert.throws(() => remoteConfig(undefined, env));
  assert.throws(() => remoteConfig('production', {}));
  assert.throws(() => remoteConfig('staging', { ...env, STAGING_LOGIN_MAILER: 'bad"name' }));
  assert.throws(() =>
    remoteConfig('production', { ...env, STAGING_D1_DATABASE_ID: env.PRODUCTION_D1_DATABASE_ID }),
  );
});
test('isolates remote bindings and keeps existing production worker name', () => {
  const live = remoteConfig('production', env);
  const stage = remoteConfig('staging', env);
  assert.match(live, /name = "linknote-sync-server"/);
  assert.match(stage, /bucket_name = "linknote-attachments-staging"/);
  assert.match(stage, /service = "mail-stage"/);
  assert.ok(!live.includes('local-development') && !live.includes(env.STAGING_D1_DATABASE_ID));
});
test('rejects missing secrets and disconnected D1 before deployment', () => {
  assert.throws(() => preflight('staging', env, () => '[]'), /AUTH_SECRET/);
  const run = (cmd) =>
    ({ secret: '[{"name":"AUTH_SECRET"},{"name":"ADMIN_EMAILS"}]', deployments: '[{}]', d1: '[{"success":false}]' })[cmd];
  assert.throws(() => preflight('staging', env, run), /D1/);
});
