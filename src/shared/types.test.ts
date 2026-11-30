import { describe, expect, it } from 'vitest';
import {
  absenceStatusSchema,
  deployStatusSchema,
  holidayKindSchema,
  isoDateSchema,
  planningStreamSchema,
  processAreaSchema,
} from './types.js';

describe('shared domain schemas', () => {
  it('accepts valid ISO calendar dates and rejects impossible or malformed ones', () => {
    expect(isoDateSchema.safeParse('2026-11-30').success).toBe(true);
    expect(isoDateSchema.safeParse('2024-02-29').success).toBe(true);
    expect(isoDateSchema.safeParse('2026-02-29').success).toBe(false);
    expect(isoDateSchema.safeParse('2026-02-31').success).toBe(false);
    expect(isoDateSchema.safeParse('2026-13-01').success).toBe(false);
    expect(isoDateSchema.safeParse('0000-00-00').success).toBe(false);
    expect(isoDateSchema.safeParse('2026-1-3').success).toBe(false);
    expect(isoDateSchema.safeParse('not-a-date').success).toBe(false);
  });

  it('validates absence, deploy, holiday, stream, and process enums', () => {
    expect(absenceStatusSchema.parse('confirmed')).toBe('confirmed');
    expect(absenceStatusSchema.parse('preliminary')).toBe('preliminary');
    expect(absenceStatusSchema.parse('half_day')).toBe('half_day');
    expect(absenceStatusSchema.safeParse('unknown').success).toBe(false);

    expect(deployStatusSchema.parse('bugfix_only')).toBe('bugfix_only');
    expect(holidayKindSchema.parse('public_holiday')).toBe('public_holiday');
    expect(planningStreamSchema.parse('impacting_event')).toBe('impacting_event');
    expect(processAreaSchema.parse('HR')).toBe('HR');
  });
});
