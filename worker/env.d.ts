interface Env {
  ROOMS: DurableObjectNamespace<import('./room').Room>;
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
