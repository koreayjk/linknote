import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));

export function remoteConfig(target, env) {
  if (!['staging', 'production'].includes(target)) throw new Error('Specify staging or production');
  const prefix = target.toUpperCase();
  const id = env[prefix + '_D1_DATABASE_ID'];
  const mailer = env[prefix + '_LOGIN_MAILER'];
  if (
    !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id ?? '') ||
    /^0{8}-0{4}-0{4}-0{4}-0{12}$/.test(id)
  )
    throw new Error('Missing or invalid ' + prefix + '_D1_DATABASE_ID');
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(mailer ?? ''))
    throw new Error('Missing or invalid ' + prefix + '_LOGIN_MAILER');
  if (env.STAGING_D1_DATABASE_ID?.toLowerCase() === env.PRODUCTION_D1_DATABASE_ID?.toLowerCase())
    throw new Error('Staging and production must use distinct databases');
  const suffix = target === 'production' ? '' : '-staging';
  return (
    readFileSync(resolve(root, 'wrangler.toml'), 'utf8')
      .replace(/^# Local development.*\n/, '')
      .replaceAll('-dev"', suffix + '"')
      .replace('"local-development"', JSON.stringify(id)) +
    '\n[[services]]\nbinding = "LOGIN_MAILER"\nservice = ' +
    JSON.stringify(mailer) +
    '\n'
  );
}

export function preflight(target, env, run) {
  const secrets = JSON.parse(run('secret', 'list', '--format', 'json'));
  if (!secrets.some((s) => s.name === 'AUTH_SECRET'))
    throw new Error('Missing Worker secret AUTH_SECRET');
  if (!secrets.some((s) => s.name === 'ADMIN_EMAILS'))
    throw new Error('Missing Worker secret ADMIN_EMAILS');
  if (secrets.some((s) => s.name === 'ALLOW_DEV_QUICK_LOGIN'))
    throw new Error('Remove development login secret');
  const suffix = target === 'production' ? '' : '-staging';
  run('r2', 'bucket', 'info', 'linknote-attachments' + suffix, '--json');
  const deployments = JSON.parse(
    run('deployments', 'list', '--name', env[target.toUpperCase() + '_LOGIN_MAILER'], '--json'),
  );
  if (!(deployments.deployments ?? deployments).length)
    throw new Error('LOGIN_MAILER has no deployments');
  const sql =
    'SELECT 1 AS ready FROM spaces,space_members,folders,documents,published_pages,groups,group_members,invite_links,folder_group_permissions,login_challenges,signup_invites,app_members,member_suspensions LIMIT 0';
  const db = JSON.parse(run('d1', 'execute', 'DB', '--remote', '--json', '--command', sql));
  if (db[0]?.success !== true) throw new Error('Remote D1 schema check failed');
}

function main([action, target]) {
  if (!['check', 'deploy', 'bundle'].includes(action)) throw new Error('Unknown command');
  const config = remoteConfig(target, process.env);
  const path = resolve(root, '.release-' + randomUUID() + '.toml');
  const run = (...args) =>
    execFileSync(resolve(root, 'node_modules/.bin/wrangler'), [...args, '--config', path], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'inherit'],
    });
  writeFileSync(path, config, { flag: 'wx' });
  try {
    console.log(run('deploy', '--dry-run'));
    if (action === 'bundle') return;
    preflight(target, process.env, run);
    console.log(target + ' preflight passed');
    if (action === 'deploy') console.log(run('deploy'));
  } finally {
    unlinkSync(path);
  }
}
if (resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (err) {
    console.error(err.message);
    process.exitCode = 1;
  }
}
