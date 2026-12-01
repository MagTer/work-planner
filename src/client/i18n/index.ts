import { en, type Catalogue, type MessageKey } from './en.js';

export type { MessageKey } from './en.js';

/** BCP 47 tag used for dates and numbers; it travels with the catalogue. */
export const LOCALE = 'en-GB';
const catalogue: Catalogue = en;

export type MessageParams = Record<string, string | number>;

/**
 * The message for `key` with `{name}` placeholders filled. A placeholder without a value is left
 * visible as `{name}` rather than blanked, so a missing parameter shows up on screen and in tests.
 */
export function t(key: MessageKey, params: MessageParams = {}): string {
  return catalogue[key].replace(/\{(\w+)\}/g, (whole, name: string) => {
    const v = params[name];
    return v === undefined ? whole : typeof v === 'number' ? formatNumber(v) : v;
  });
}

const numberFormat = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 2 });
export function formatNumber(n: number): string {
  return numberFormat.format(n);
}

const dateFormat = new Intl.DateTimeFormat(LOCALE, {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});
/** `2026-12-01` → `1 Dec 2026`. ISO dates are calendar dates, so they are formatted in UTC. */
export function formatDate(iso: string): string {
  return dateFormat.format(new Date(`${iso}T00:00:00Z`));
}

const monthFormat = new Intl.DateTimeFormat(LOCALE, { month: 'long', year: 'numeric', timeZone: 'UTC' });
export function formatMonth(iso: string): string {
  return monthFormat.format(new Date(`${iso}T00:00:00Z`));
}

const weekdayFormat = new Intl.DateTimeFormat(LOCALE, { weekday: 'narrow', timeZone: 'UTC' });
export function formatWeekdayInitial(iso: string): string {
  return weekdayFormat.format(new Date(`${iso}T00:00:00Z`));
}

/** A list in the locale's style: `a, b and c`. */
export function formatList(items: string[]): string {
  return new Intl.ListFormat(LOCALE, { style: 'long', type: 'conjunction' }).format(items);
}

const shortMonthFormat = new Intl.DateTimeFormat(LOCALE, { month: 'short', timeZone: 'UTC' });
export function formatShortMonth(year: number, month1Based: number): string {
  return shortMonthFormat.format(new Date(Date.UTC(year, month1Based - 1, 1)));
}

const longMonthFormat = new Intl.DateTimeFormat(LOCALE, { month: 'long', timeZone: 'UTC' });
export function formatMonthName(year: number, month1Based: number): string {
  return longMonthFormat.format(new Date(Date.UTC(year, month1Based - 1, 1)));
}

const percentFormat = new Intl.NumberFormat(LOCALE, { style: 'percent', maximumFractionDigits: 0 });
export function formatPercent(share: number): string {
  return percentFormat.format(share);
}
