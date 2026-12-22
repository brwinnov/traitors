// Runs before each deploy in GitHub Actions. Finds or creates the Turnstile widget and
// hands its keys to the build and the Worker. Without access it changes nothing, and
// the site deploys without a human check. Secrets are masked in the log.
import { randomBytes } from 'node:crypto';
import { appendFileSync, writeFileSync } from 'node:fs';

const { CLOUDFLARE_API_TOKEN: token, CLOUDFLARE_ACCOUNT_ID: account, GITHUB_ENV, SECRETS_FILE } = process.env;
const NAME = 'Traitors Night';
const DOMAIN = 'traitors.brwinnov.app';
const WORKER = 'traitors-night';

async function api(path, method = 'GET', body) {
  const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}${path}`, {
    method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: body && JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!data.success) throw new Error(`${method} ${path.split('/').slice(0, 3).join('/')}: http ${res.status}, code ${(data.errors ?? []).map((e) => e.code).join(',') || 'none'}`);
  return data.result;
}
const mask = (value) => console.log(`::add-mask::${value}`);

const smokeKey = randomBytes(16).toString('hex');
mask(smokeKey);
const secrets = { SMOKE_KEY: smokeKey };
appendFileSync(GITHUB_ENV, `SMOKE_KEY=${smokeKey}\n`);

try {
  const all = await api('/challenges/widgets?per_page=100');
  const existing = all.find((w) => w.name === NAME && w.domains?.includes(DOMAIN));
  const widget = existing
    ? await api(`/challenges/widgets/${existing.sitekey}`)
    : await api('/challenges/widgets', 'POST', { name: NAME, domains: [DOMAIN], mode: 'managed' });
  let secret = widget.secret;
  if (secret) mask(secret);
  if (!secret) {
    // Not readable any more. That is fine as long as the Worker already has it.
    const held = await api(`/workers/scripts/${WORKER}/secrets`);
    if (!held.some((s) => s.name === 'TURNSTILE_SECRET')) {
      secret = (await api(`/challenges/widgets/${widget.sitekey}/rotate_secret`, 'POST', { invalidate_immediately: true })).secret;
      mask(secret);
    }
  }
  if (secret) secrets.TURNSTILE_SECRET = secret;
  appendFileSync(GITHUB_ENV, `TURNSTILE_SITE_KEY=${widget.sitekey}\n`);
  console.log(`Human check: ${existing ? 'found' : 'created'} the widget.`);
} catch (e) {
  console.log(`::warning title=No human check::${e.message}. Give the Cloudflare token the permission Account, Turnstile, Edit.`);
}
writeFileSync(SECRETS_FILE, JSON.stringify(secrets), { mode: 0o600 });
