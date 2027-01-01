#!/usr/bin/env node
// Production release: date version (scripts/release-version.mjs) injected as
// the single source of truth into the Vite build (VITE_APP_VERSION) and the
// Worker vars APP_VERSION / APP_COMMIT / APP_DEPLOYED_AT, deployed with the
// Cloudflare Worker --tag vYY.MM.DD.x, and only then is the git tag pushed
// to claim the number. Dev/preview builds show "dev" and claim nothing.
// The upstream Magic Resume baseline (v2.0.15, package.json version and the
// non-commercial restriction in LICENSE/RESHARE.md) is untouched, as is the
// legacy/reshare-v1 rollback branch. Requires CLOUDFLARE_API_TOKEN /
// CLOUDFLARE_ACCOUNT_ID in the environment and a clean, pushed HEAD.
// --keep-vars preserves the ADMIN_PASSWORD / SESSION_SECRET secrets.
import { execFileSync } from 'node:child_process';
import { computeRelease } from './release-version.mjs';

function run(cmd, args, env = {}) {
  console.log(`$ ${cmd} ${args.join(' ')}`);
  execFileSync(cmd, args, { stdio: 'inherit', env: { ...process.env, ...env } });
}
function git(args) {
  const env = { ...process.env };
  if (!env.GIT_SSH_COMMAND) {
    env.GIT_SSH_COMMAND = 'ssh -i ~/.ssh/subpanel-deploy -o IdentitiesOnly=yes';
  }
  return execFileSync('git', args, { encoding: 'utf8', env }).trim();
}

if (git(['status', '--porcelain'])) throw new Error('working tree is not clean');
const head = git(['rev-parse', 'HEAD']);
git(['fetch', '--quiet', 'origin']);
if (!git(['branch', '-r', '--contains', head])) {
  throw new Error('HEAD is not on any pushed remote branch; push first');
}

const release = computeRelease();
console.log('release', JSON.stringify(release));

run('pnpm', ['run', 'build'], { VITE_APP_VERSION: release.version });

const wranglerArgs = ['wrangler', 'deploy', '--tag', release.tag, '--keep-vars',
  '--var', `APP_VERSION:${release.version}`,
  '--var', `APP_COMMIT:${release.commit}`,
  '--var', `APP_DEPLOYED_AT:${release.deployedAt}`];
if (process.env.WRANGLER_CONFIG) wranglerArgs.push('--config', process.env.WRANGLER_CONFIG);
run('npx', wranglerArgs);

git(['tag', release.tag]);
run('git', ['push', 'origin', release.tag]);
console.log(`deployed ${release.version} (${release.tag}) commit ${release.commit}`);
