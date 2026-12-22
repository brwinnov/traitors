/**
 * Cloudflare Turnstile: the browser solves a check and sends us a one-time token,
 * and we ask Cloudflare whether that token is real.
 */
export type HumanAction = 'host' | 'join';

const VERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

export async function isHuman(request: Request, env: Env, token: unknown, action: HumanAction): Promise<boolean> {
  // Not set up: local development, tests, or a deploy without Turnstile access.
  // The site key counts too: secrets outlive a deploy, and a page built without the key shows no check.
  if (!env.TURNSTILE_SECRET || !env.TURNSTILE_SITE_KEY) return true;
  // The check after each deploy plays a game as a script. Its key is new on every deploy.
  if (env.SMOKE_KEY && request.headers.get('x-smoke-key') === env.SMOKE_KEY) return true;
  if (typeof token !== 'string' || !/^[\x21-\x7e]{1,2048}$/.test(token)) return false;

  let result: { success: boolean; hostname?: string; action?: string; 'error-codes'?: string[] };
  try {
    const res = await fetch(VERIFY, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ secret: env.TURNSTILE_SECRET, response: token }),
      signal: AbortSignal.timeout(5000),
    });
    result = await res.json();
  } catch (e) {
    // An outage at Turnstile should not close the castle. The rate limits still hold.
    console.error('turnstile unreachable', e);
    return true;
  }
  if (result.success) return result.hostname === new URL(request.url).hostname && result.action === action;
  const codes = result['error-codes'] ?? [];
  if (codes.some((c) => c === 'internal-error' || c.endsWith('-input-secret'))) {
    console.error('turnstile cannot answer', codes); // its fault or ours, not the visitor's
    return true;
  }
  return false;
}
