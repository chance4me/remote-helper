/* Builds the Cloudflare Worker (OpenNext) and makes sure no local secret goes into it.

   `opennextjs-cloudflare build` copies the values of .env, .env.local, .env.production(.local) into the Worker
   bundle (.open-next/cloudflare/next-env.mjs) and uses them for any variable Cloudflare does not set.
   .env.local holds your LOCAL DATABASE_URL, ENCRYPTION_KEY and ADMIN_PASSWORD: they must never be uploaded,
   and a secret you forgot to set in Cloudflare must fail loudly instead of silently using the local value.
   So after the build this script empties that file and checks that no local value is left in the output.

   Usage (from resume-helper-server): node scripts/cf-build.mjs   (pnpm cf:build) */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'dotenv';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, '.open-next');

const bin = path.join(root, 'node_modules', '.bin', process.platform === 'win32' ? 'opennextjs-cloudflare.cmd' : 'opennextjs-cloudflare');
const res = spawnSync(bin, ['build', ...process.argv.slice(2)], { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' });
if (res.status !== 0) process.exit(res.status ?? 1);

// 1. no values from local .env files in the Worker
const envFile = path.join(out, 'cloudflare', 'next-env.mjs');
if (!existsSync(envFile)) {
  console.error(`[cf-build] ${path.relative(root, envFile)} not found: the OpenNext output changed, check this script.`);
  process.exit(1);
}
writeFileSync(envFile, ['production', 'development', 'test'].map((m) => `export const ${m} = {};\n`).join(''));

// 2. double check: no secret value of a local env file appears anywhere in the build output
const secrets = new Set();
for (const dir of [root, path.dirname(root)]) {
  for (const name of ['.env', '.env.local', '.env.production', '.env.production.local', '.dev.vars']) {
    const file = path.join(dir, name);
    if (!existsSync(file)) continue;
    for (const [key, value] of Object.entries(parse(readFileSync(file)))) {
      if (/SECRET|KEY|PASSWORD|DATABASE_URL|TOKEN/i.test(key) && value && value.length >= 8) secrets.add(value);
    }
  }
}
if (secrets.size) {
  const leaks = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = path.join(dir, name);
      const st = statSync(p);
      if (st.isDirectory()) walk(p);
      else if (st.size < 50_000_000 && /\.(m?js|cjs|json|html|txt|map)$/.test(name)) {
        const text = readFileSync(p, 'utf8');
        if ([...secrets].some((s) => text.includes(s))) leaks.push(path.relative(root, p));
      }
    }
  };
  walk(out);
  if (leaks.length) {
    console.error('[cf-build] A local secret value was found in the Worker build output. Do NOT deploy:');
    for (const l of leaks) console.error(`  ${l}`);
    process.exit(1);
  }
}
console.log('[cf-build] OK: Worker built in .open-next/, local .env values removed.');
