import { useEffect, useRef, useState } from 'preact/hooks';

interface Turnstile {
  render(el: HTMLElement, options: Record<string, unknown>): string;
  reset(id: string): void;
  remove(id: string): void;
}
declare global {
  interface Window {
    turnstile?: Turnstile;
  }
}

const SCRIPT = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
let loading: Promise<Turnstile> | null = null;

function load(): Promise<Turnstile> {
  loading ??= new Promise<Turnstile>((resolve, reject) => {
    const el = document.createElement('script');
    el.src = SCRIPT;
    el.onload = () => (window.turnstile ? resolve(window.turnstile) : reject());
    el.onerror = reject;
    document.head.append(el);
  }).catch((e) => {
    loading = null; // let the next attempt try again
    throw e;
  });
  return loading;
}

/**
 * Cloudflare's human check. `ready` turns true once there is a token to send.
 * A token works once, so call `renew` after a request that failed.
 */
export function useHumanCheck(action: 'host' | 'join') {
  const box = useRef<HTMLDivElement>(null);
  const widget = useRef<string | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [needsTap, setNeedsTap] = useState(false);

  useEffect(() => {
    if (!__TURNSTILE_KEY__) return;
    let gone = false;
    load().then((turnstile) => {
      if (gone || !box.current) return;
      widget.current = turnstile.render(box.current, {
        sitekey: __TURNSTILE_KEY__,
        action,
        theme: 'dark',
        size: 'flexible',
        callback: (t: string) => {
          setToken(t);
          setFailed(false);
        },
        'before-interactive-callback': () => setNeedsTap(true),
        'after-interactive-callback': () => setNeedsTap(false),
        'expired-callback': () => setToken(null),
        'error-callback': () => {
          setToken(null);
          setFailed(true);
          return true; // handled here; Turnstile keeps retrying by itself
        },
      });
    }, () => setFailed(true));
    return () => {
      gone = true;
      if (widget.current) window.turnstile?.remove(widget.current);
    };
  }, []);

  return {
    ready: !__TURNSTILE_KEY__ || token !== null,
    token: token ?? undefined,
    /** What the button says until `ready`. */
    waiting: needsTap ? 'Tick the box above first' : 'Checking that you are human…',
    renew() {
      if (!widget.current) return;
      setToken(null);
      window.turnstile?.reset(widget.current);
    },
    element: __TURNSTILE_KEY__ ? (
      <div class="human">
        <div ref={box} />
        {failed && <p class="alert" role="alert">The human check could not load. Turn off any ad blocker for this page, then reload it.</p>}
      </div>
    ) : null,
  };
}
