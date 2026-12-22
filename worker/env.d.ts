interface Env {
  ROOMS: DurableObjectNamespace<import('./room').Room>;
  STATS: DurableObjectNamespace<import('./stats').Stats>;
  ASSETS: Fetcher;
  /** All set by the deploy. The human check is on only with both a site key and a secret. */
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET?: string;
  SMOKE_KEY?: string;
  STATS_LIMITER: RateLimit;
  CREATE_LIMITER: RateLimit;
  JOIN_LIMITER: RateLimit;
  CONNECT_LIMITER: RateLimit;
}
declare namespace Cloudflare {
  interface GlobalProps {
    mainModule: typeof import('./index');
  }
  interface Env extends globalThis.Env {}
}
