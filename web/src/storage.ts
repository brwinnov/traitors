/**
 * Seats live in localStorage, so a refresh or a crashed browser gets you back in.
 * Opening a link with ?as=2 uses a separate set of seats, which lets one browser
 * hold several players while testing.
 */
const as = new URLSearchParams(location.search).get('as');
const prefix = `traitors-night${as ? `:${as}` : ''}`;

export const withAs = (path: string) => (as ? `${path}?as=${encodeURIComponent(as)}` : path);

function read(key: string): string | null {
  try {
    return localStorage.getItem(`${prefix}:${key}`);
  } catch {
    return null; // storage can be blocked in private windows
  }
}
function write(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(`${prefix}:${key}`);
    else localStorage.setItem(`${prefix}:${key}`, value);
  } catch {
    // The game still works; only the seat will not survive a refresh.
  }
}

export type SeatKind = 'host' | 'player';
export type ScreenKind = SeatKind | 'tv';

export const seatToken = (code: string, kind: SeatKind) => read(`${kind}:${code}`);

export function saveSeat(code: string, kind: SeatKind, token: string) {
  write(`${kind}:${code}`, token);
  write('last', JSON.stringify({ code, kind }));
}
export function forgetSeat(code: string, kind: SeatKind) {
  write(`${kind}:${code}`, null);
  if (lastSeat()?.code === code) write('last', null);
}
export function lastSeat(): { code: string; kind: SeatKind } | null {
  try {
    const last = JSON.parse(read('last') ?? 'null');
    return last && seatToken(last.code, last.kind) ? last : null;
  } catch {
    return null;
  }
}

export const soundPref = {
  get: (kind: ScreenKind) => (read(`sound:${kind}`) ?? (kind === 'player' ? 'off' : 'on')) === 'on',
  set: (kind: ScreenKind, on: boolean) => write(`sound:${kind}`, on ? 'on' : 'off'),
};
