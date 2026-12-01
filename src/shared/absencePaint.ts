import { z } from 'zod';
import { addDays, daysBetween } from './engine/dates.js';
import {
  absenceStatusSchema,
  isoDateSchema,
  uuidSchema,
  type Absence,
  type AbsenceStatus,
} from './types.js';

// Drag-to-paint absences (work-planner:WORK-PLANNER-U5, R3.1). A paint stroke covers one person
// and one date range; it either sets every day of the range to one status or, with
// `status: null`, erases the range. What was there before is cut, never stacked under the new
// stroke: two overlapping records would leave the old status visible to the engine, which lets
// the largest share win (availability.ts), so repainting a vacation as a half day would change
// nothing.

/** Longest single stroke, in days (both ends). One year is more than any absence in the workbook. */
export const PAINT_MAX_RANGE_DAYS = 366;

export const paintAbsenceSchema = z
  .object({
    personId: uuidSchema,
    startDate: isoDateSchema,
    endDate: isoDateSchema,
    /** `null` erases the range. */
    status: absenceStatusSchema.nullable(),
    note: z.string().trim().max(300).nullable().optional(),
  })
  .refine((d) => d.endDate >= d.startDate, {
    message: 'endDate must be on or after startDate',
    path: ['endDate'],
  })
  .refine((d) => daysBetween(d.startDate, d.endDate) + 1 <= PAINT_MAX_RANGE_DAYS, {
    message: `A stroke covers at most ${PAINT_MAX_RANGE_DAYS} days`,
    path: ['endDate'],
  });
export type PaintAbsenceInput = z.infer<typeof paintAbsenceSchema>;

export interface PaintPlan {
  deletes: string[];
  updates: Array<{ id: string; startDate: string; endDate: string }>;
  creates: Array<{ startDate: string; endDate: string; status: AbsenceStatus; note: string | null }>;
}

/**
 * The record changes that make `[startDate, endDate]` of one person read `status` (or nothing,
 * for `null`), keeping every day outside the range exactly as it was. `existing` must be that
 * person's absences; records of anyone else are ignored.
 */
export function planAbsencePaint(
  existing: ReadonlyArray<Pick<Absence, 'id' | 'personId' | 'startDate' | 'endDate' | 'status' | 'note'>>,
  stroke: Pick<PaintAbsenceInput, 'personId' | 'startDate' | 'endDate' | 'status'> & {
    note?: string | null;
  },
): PaintPlan {
  const plan: PaintPlan = { deletes: [], updates: [], creates: [] };
  const { startDate: from, endDate: to } = stroke;

  for (const a of existing) {
    if (a.personId !== stroke.personId) continue;
    if (a.endDate < from || a.startDate > to) continue;

    const keepsLeft = a.startDate < from;
    const keepsRight = a.endDate > to;
    if (!keepsLeft && !keepsRight) {
      plan.deletes.push(a.id);
    } else if (keepsLeft && keepsRight) {
      // The stroke lands inside the record: the record keeps its left part and a copy
      // takes the right part.
      plan.updates.push({ id: a.id, startDate: a.startDate, endDate: addDays(from, -1) });
      plan.creates.push({
        startDate: addDays(to, 1),
        endDate: a.endDate,
        status: a.status,
        note: a.note,
      });
    } else if (keepsLeft) {
      plan.updates.push({ id: a.id, startDate: a.startDate, endDate: addDays(from, -1) });
    } else {
      plan.updates.push({ id: a.id, startDate: addDays(to, 1), endDate: a.endDate });
    }
  }

  if (stroke.status !== null) {
    plan.creates.push({
      startDate: from,
      endDate: to,
      status: stroke.status,
      note: stroke.note ?? null,
    });
  }
  return plan;
}
