/** Turns a User-Agent into two broad labels. Versions and models are dropped on purpose. */

const BOT = /bot|crawl|spider|slurp|preview|headless|lighthouse|facebookexternalhit|^WhatsApp|monitor/i;

/** Real browsers only: link previews, crawlers and our own deploy check do not count. */
export const isBrowser = (ua: string) => /^Mozilla\//.test(ua) && !BOT.test(ua);

/** `touch` tells an iPad from a Mac, since both send the same User-Agent. */
export function deviceOf(ua: string, touch: boolean): string {
  if (/iPhone|iPod/.test(ua)) return 'iPhone';
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && touch)) return 'iPad';
  if (/Android/.test(ua)) return /Mobile/.test(ua) ? 'Android phone' : 'Android tablet';
  if (/Windows/.test(ua)) return 'Windows PC';
  if (/Macintosh/.test(ua)) return 'Mac';
  if (/CrOS/.test(ua)) return 'Chromebook';
  if (/Linux/.test(ua)) return 'Linux PC';
  return 'Other';
}

export function browserOf(ua: string): string {
  // Order matters: most browsers also claim to be Chrome and Safari.
  if (/Edg(e|A|iOS)?\//.test(ua)) return 'Edge';
  if (/OPR\/|OPT\//.test(ua)) return 'Opera';
  if (/SamsungBrowser\//.test(ua)) return 'Samsung Internet';
  if (/Firefox\/|FxiOS\//.test(ua)) return 'Firefox';
  if (/; wv\)|FBAN|FBAV|Instagram|Discord/.test(ua)) return 'Inside another app';
  if (/Chrome\/|CriOS\//.test(ua)) return 'Chrome';
  if (/Version\/.*Safari\//.test(ua)) return 'Safari';
  if (/iPhone|iPad/.test(ua)) return 'Inside another app'; // iOS web views leave out "Safari"
  return 'Other';
}
