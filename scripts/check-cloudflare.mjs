// Explains why a deploy was refused. Logs of a public repository are public,
// so this prints yes/no answers only: no ids, names or tokens.
const token = process.env.CLOUDFLARE_API_TOKEN ?? '';
const account = process.env.CLOUDFLARE_ACCOUNT_ID ?? '';
const ZONE = 'brwinnov.app';

async function ask(path) {
  try {
    const res = await fetch(`https://api.cloudflare.com/client/v4${path}`, { headers: { authorization: `Bearer ${token.trim()}` } });
    const body = await res.json().catch(() => ({}));
    return { ok: body.success === true, status: res.status, codes: (body.errors ?? []).map((e) => e.code).join(','), result: body.result };
  } catch {
    return { ok: false, status: 'no answer', codes: '', result: null };
  }
}
const say = (label, r) => console.log(`${label}: ${r.ok ? 'yes' : `NO (http ${r.status}, code ${r.codes || 'none'})`}`);
const id = encodeURIComponent(account.trim());

console.log(`Token has stray spaces or line breaks: ${token !== token.trim() || /\s/.test(token.trim()) ? 'YES' : 'no'}`);
console.log(`Account ID is 32 hex characters: ${/^[0-9a-f]{32}$/.test(account) ? 'yes' : `NO (length ${account.length})`}`);
say('Token is valid (as a user token)', await ask('/user/tokens/verify'));
say('Token is valid (as an account token)', await ask(`/accounts/${id}/tokens/verify`));
const accounts = await ask('/accounts?per_page=50');
console.log(`Accounts the token can see: ${accounts.result?.length ?? 0}. Includes this account ID: ${accounts.result?.some((a) => a.id === account.trim()) ? 'yes' : 'NO'}`);
say('Can read Workers in this account', await ask(`/accounts/${id}/workers/scripts`));
const zones = await ask(`/zones?name=${ZONE}`);
const zone = zones.result?.[0];
console.log(`Can see ${ZONE}: ${zone ? 'yes' : 'NO'}`);
if (zone) {
  console.log(`${ZONE} is in this account: ${zone.account?.id === account.trim() ? 'yes' : 'NO'}`);
  say(`Can read Workers routes on ${ZONE}`, await ask(`/zones/${zone.id}/workers/routes`));
}
