/** What the public stats page shows. Totals only: nothing here describes a single visitor. */
export interface StatsView {
  /** First day counted, YYYY-MM-DD (UTC). */
  since: string;
  today: number;
  /** Visitors are told apart within a day only, so someone who returns tomorrow counts again. */
  visitors: number;
  games: number;
  players: number;
  /** The last 14 days, oldest first. */
  days: { day: string; count: number }[];
  countries: Tally[];
  cities: (Tally & { country: string })[];
  devices: Tally[];
  browsers: Tally[];
}
export interface Tally {
  key: string;
  count: number;
}
