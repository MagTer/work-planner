import { describe, expect, it } from 'vitest';
import { paintAbsenceSchema, planAbsencePaint } from './absencePaint.js';
import type { Absence } from './types.js';

const P = '11111111-1111-4111-8111-111111111111';
const Q = '22222222-2222-4222-8222-222222222222';

function absence(id: string, startDate: string, endDate: string, extra: Partial<Absence> = {}): Absence {
  return { id, personId: P, startDate, endDate, status: 'confirmed', note: null, ...extra };
}

describe('planAbsencePaint', () => {
  it('creates the stroke when nothing is there', () => {
    expect(
      planAbsencePaint([], { personId: P, startDate: '2026-12-07', endDate: '2026-12-09', status: 'preliminary' }),
    ).toEqual({
      deletes: [],
      updates: [],
      creates: [{ startDate: '2026-12-07', endDate: '2026-12-09', status: 'preliminary', note: null }],
    });
  });

  it('replaces a record the stroke covers whole, instead of stacking on it', () => {
    const plan = planAbsencePaint([absence('a', '2026-12-08', '2026-12-08')], {
      personId: P,
      startDate: '2026-12-07',
      endDate: '2026-12-09',
      status: 'half_day',
    });
    expect(plan.deletes).toEqual(['a']);
    expect(plan.creates).toHaveLength(1);
  });

  it('trims a record that sticks out on either side', () => {
    const plan = planAbsencePaint(
      [absence('left', '2026-12-01', '2026-12-08'), absence('right', '2026-12-09', '2026-12-15')],
      { personId: P, startDate: '2026-12-07', endDate: '2026-12-10', status: null },
    );
    expect(plan).toEqual({
      deletes: [],
      updates: [
        { id: 'left', startDate: '2026-12-01', endDate: '2026-12-06' },
        { id: 'right', startDate: '2026-12-11', endDate: '2026-12-15' },
      ],
      creates: [],
    });
  });

  it('splits a record the stroke lands inside, keeping status and note on both halves', () => {
    const plan = planAbsencePaint(
      [absence('a', '2026-12-01', '2026-12-31', { status: 'parental_leave', note: 'FL' })],
      { personId: P, startDate: '2026-12-10', endDate: '2026-12-10', status: null },
    );
    expect(plan).toEqual({
      deletes: [],
      updates: [{ id: 'a', startDate: '2026-12-01', endDate: '2026-12-09' }],
      creates: [{ startDate: '2026-12-11', endDate: '2026-12-31', status: 'parental_leave', note: 'FL' }],
    });
  });

  it('leaves records that only touch the stroke, and other people, alone', () => {
    const plan = planAbsencePaint(
      [
        absence('before', '2026-12-01', '2026-12-06'),
        absence('after', '2026-12-11', '2026-12-12'),
        { ...absence('other', '2026-12-08', '2026-12-08'), personId: Q },
      ],
      { personId: P, startDate: '2026-12-07', endDate: '2026-12-10', status: null },
    );
    expect(plan).toEqual({ deletes: [], updates: [], creates: [] });
  });
});

describe('paintAbsenceSchema', () => {
  it('refuses a reversed range and an over-long stroke', () => {
    const base = { personId: P, status: 'confirmed' as const };
    expect(paintAbsenceSchema.safeParse({ ...base, startDate: '2026-12-09', endDate: '2026-12-08' }).success).toBe(false);
    expect(paintAbsenceSchema.safeParse({ ...base, startDate: '2026-01-01', endDate: '2027-01-01' }).success).toBe(true);
    expect(paintAbsenceSchema.safeParse({ ...base, startDate: '2026-01-01', endDate: '2027-01-02' }).success).toBe(false);
  });

  it('accepts null as the erase status', () => {
    expect(
      paintAbsenceSchema.safeParse({ personId: P, startDate: '2026-12-08', endDate: '2026-12-08', status: null }).success,
    ).toBe(true);
  });
});
