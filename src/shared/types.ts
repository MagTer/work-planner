import { z } from 'zod';

export const isoDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected ISO date YYYY-MM-DD');

export const absenceStatusSchema = z.enum([
  'confirmed',
  'preliminary',
  'half_day',
  'parental_leave',
  'other_leave',
]);
export type AbsenceStatus = z.infer<typeof absenceStatusSchema>;

export const deployStatusSchema = z.enum([
  'deploy',
  'no_deploy',
  'bugfix_only',
  'freeze',
]);
export type DeployStatus = z.infer<typeof deployStatusSchema>;

export const holidayKindSchema = z.enum([
  'public_holiday',
  'school_break',
  'company_bridge',
]);
export type HolidayKind = z.infer<typeof holidayKindSchema>;

export const planningStreamSchema = z.enum([
  'demo',
  'impacting_event',
  'hr',
  'ceremony',
  'freeze_window',
  'release',
]);
export type PlanningStream = z.infer<typeof planningStreamSchema>;

export const processAreaSchema = z.enum(['HR', 'WEB', 'EXTERNAL', 'HOLIDAY']);
export type ProcessArea = z.infer<typeof processAreaSchema>;

export const healthResponseSchema = z.object({
  status: z.enum(['ok', 'degraded']),
  db: z.enum(['ok', 'not_configured', 'error']),
});
export type HealthResponse = z.infer<typeof healthResponseSchema>;

export const metaResponseSchema = z.object({
  name: z.literal('work-planner'),
  version: z.string(),
});
export type MetaResponse = z.infer<typeof metaResponseSchema>;
