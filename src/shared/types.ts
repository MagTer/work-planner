import { z } from 'zod';

export const isoDateSchema = z.iso.date();
export const uuidSchema = z.uuid();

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

export const sessionInfoSchema = z.object({
  mode: z.enum(['canonical', 'sandbox']),
  workspaceId: uuidSchema,
  workspaceSlug: z.string().min(1),
  workspaceName: z.string().min(1),
  isAdmin: z.boolean(),
  sandboxExpiresAt: z.string().nullable(),
});
export type SessionInfo = z.infer<typeof sessionInfoSchema>;

const hexColorSchema = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/, 'Expected #RRGGBB hex color');

export const createTeamSchema = z.object({
  name: z.string().trim().min(1).max(100),
  shortCode: z.string().trim().min(1).max(12),
  color: hexColorSchema.default('#3b82f6'),
  participatesInDeployRotation: z.boolean().default(false),
  rotationOrder: z.number().int().min(1).max(100).nullable().optional(),
  minDevsOnDeploy: z.number().int().min(0).max(100).default(1),
});
export type CreateTeamInput = z.infer<typeof createTeamSchema>;

export const updateTeamSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  shortCode: z.string().trim().min(1).max(12).optional(),
  color: hexColorSchema.optional(),
  participatesInDeployRotation: z.boolean().optional(),
  rotationOrder: z.number().int().min(1).max(100).nullable().optional(),
  minDevsOnDeploy: z.number().int().min(0).max(100).optional(),
});
export type UpdateTeamInput = z.infer<typeof updateTeamSchema>;

export const teamSchema = z.object({
  id: uuidSchema,
  workspaceId: uuidSchema,
  name: z.string(),
  shortCode: z.string(),
  color: z.string(),
  participatesInDeployRotation: z.boolean(),
  rotationOrder: z.number().int().nullable(),
  minDevsOnDeploy: z.number().int(),
});
export type Team = z.infer<typeof teamSchema>;

export const personTeamInputSchema = z.object({
  teamId: uuidSchema,
  weight: z.number().gt(0).lte(1).default(1),
});
export type PersonTeamInput = z.infer<typeof personTeamInputSchema>;

export const createPersonSchema = z.object({
  displayName: z.string().trim().min(1).max(120),
  role: z.string().trim().min(1).max(80),
  managerName: z.string().trim().min(1).max(120).nullable().optional(),
  calendarId: uuidSchema,
  active: z.boolean().default(true),
  teams: z.array(personTeamInputSchema).max(10).default([]),
});
export type CreatePersonInput = z.infer<typeof createPersonSchema>;

export const updatePersonSchema = z.object({
  displayName: z.string().trim().min(1).max(120).optional(),
  role: z.string().trim().min(1).max(80).optional(),
  managerName: z.string().trim().min(1).max(120).nullable().optional(),
  calendarId: uuidSchema.optional(),
  active: z.boolean().optional(),
  teams: z.array(personTeamInputSchema).max(10).optional(),
});
export type UpdatePersonInput = z.infer<typeof updatePersonSchema>;

export const personSchema = z.object({
  id: uuidSchema,
  workspaceId: uuidSchema,
  displayName: z.string(),
  role: z.string(),
  managerName: z.string().nullable(),
  calendarId: uuidSchema,
  active: z.boolean(),
  teams: z.array(personTeamInputSchema),
});
export type Person = z.infer<typeof personSchema>;

export const createHolidayCalendarSchema = z.object({
  code: z
    .string()
    .trim()
    .min(2)
    .max(16)
    .transform((v) => v.toUpperCase()),
  name: z.string().trim().min(1).max(100),
});
export type CreateHolidayCalendarInput = z.infer<typeof createHolidayCalendarSchema>;

export const updateHolidayCalendarSchema = z.object({
  code: z
    .string()
    .trim()
    .min(2)
    .max(16)
    .transform((v) => v.toUpperCase())
    .optional(),
  name: z.string().trim().min(1).max(100).optional(),
});
export type UpdateHolidayCalendarInput = z.infer<typeof updateHolidayCalendarSchema>;

export const createHolidayEntrySchema = z
  .object({
    startDate: isoDateSchema,
    endDate: isoDateSchema,
    name: z.string().trim().min(1).max(140),
    kind: holidayKindSchema.default('public_holiday'),
  })
  .refine((d) => d.endDate >= d.startDate, {
    message: 'endDate must be on or after startDate',
    path: ['endDate'],
  });
export type CreateHolidayEntryInput = z.infer<typeof createHolidayEntrySchema>;

export const updateHolidayEntrySchema = z
  .object({
    startDate: isoDateSchema.optional(),
    endDate: isoDateSchema.optional(),
    name: z.string().trim().min(1).max(140).optional(),
    kind: holidayKindSchema.optional(),
  })
  .refine((d) => !(d.startDate && d.endDate && d.endDate < d.startDate), {
    message: 'endDate must be on or after startDate',
    path: ['endDate'],
  });
export type UpdateHolidayEntryInput = z.infer<typeof updateHolidayEntrySchema>;

export const holidayEntrySchema = z.object({
  id: uuidSchema,
  calendarId: uuidSchema,
  startDate: isoDateSchema,
  endDate: isoDateSchema,
  name: z.string(),
  kind: holidayKindSchema,
});
export type HolidayEntry = z.infer<typeof holidayEntrySchema>;

export const holidayCalendarSchema = z.object({
  id: uuidSchema,
  workspaceId: uuidSchema,
  code: z.string(),
  name: z.string(),
  entries: z.array(holidayEntrySchema),
});
export type HolidayCalendar = z.infer<typeof holidayCalendarSchema>;

export const createAbsenceSchema = z
  .object({
    personId: uuidSchema,
    startDate: isoDateSchema,
    endDate: isoDateSchema,
    status: absenceStatusSchema.default('confirmed'),
    note: z.string().trim().max(300).nullable().optional(),
  })
  .refine((d) => d.endDate >= d.startDate, {
    message: 'endDate must be on or after startDate',
    path: ['endDate'],
  });
export type CreateAbsenceInput = z.infer<typeof createAbsenceSchema>;

export const updateAbsenceSchema = z
  .object({
    startDate: isoDateSchema.optional(),
    endDate: isoDateSchema.optional(),
    status: absenceStatusSchema.optional(),
    note: z.string().trim().max(300).nullable().optional(),
  })
  .refine((d) => !(d.startDate && d.endDate && d.endDate < d.startDate), {
    message: 'endDate must be on or after startDate',
    path: ['endDate'],
  });
export type UpdateAbsenceInput = z.infer<typeof updateAbsenceSchema>;

export const absenceSchema = z.object({
  id: uuidSchema,
  personId: uuidSchema,
  startDate: isoDateSchema,
  endDate: isoDateSchema,
  status: absenceStatusSchema,
  note: z.string().nullable(),
});
export type Absence = z.infer<typeof absenceSchema>;

export const upsertRoleCapacityRuleSchema = z.object({
  role: z.string().trim().min(1).max(80),
  minAvailableWeekdays: z.number().int().min(0).max(500),
  minAvailableDeployDays: z.number().int().min(0).max(500),
});
export type UpsertRoleCapacityRuleInput = z.infer<typeof upsertRoleCapacityRuleSchema>;

export const roleCapacityRuleSchema = z.object({
  id: uuidSchema,
  workspaceId: uuidSchema,
  role: z.string(),
  minAvailableWeekdays: z.number().int(),
  minAvailableDeployDays: z.number().int(),
});
export type RoleCapacityRule = z.infer<typeof roleCapacityRuleSchema>;

export const createDeploySlotSchema = z.object({
  deployDate: isoDateSchema,
  status: deployStatusSchema.default('deploy'),
  leadTeamId: uuidSchema.nullable().optional(),
  leadPersonId: uuidSchema.nullable().optional(),
  comment: z.string().trim().max(400).nullable().optional(),
});
export type CreateDeploySlotInput = z.infer<typeof createDeploySlotSchema>;

export const updateDeploySlotSchema = z.object({
  deployDate: isoDateSchema.optional(),
  status: deployStatusSchema.optional(),
  leadTeamId: uuidSchema.nullable().optional(),
  leadPersonId: uuidSchema.nullable().optional(),
  comment: z.string().trim().max(400).nullable().optional(),
});
export type UpdateDeploySlotInput = z.infer<typeof updateDeploySlotSchema>;

export const deploySlotSchema = z.object({
  id: uuidSchema,
  workspaceId: uuidSchema,
  deployDate: isoDateSchema,
  status: deployStatusSchema,
  leadTeamId: uuidSchema.nullable(),
  leadPersonId: uuidSchema.nullable(),
  comment: z.string().nullable(),
});
export type DeploySlot = z.infer<typeof deploySlotSchema>;

export const createPlanningItemSchema = z
  .object({
    stream: planningStreamSchema,
    processArea: processAreaSchema.nullable().optional(),
    title: z.string().trim().min(1).max(160),
    startDate: isoDateSchema,
    endDate: isoDateSchema,
    reminderDate: isoDateSchema.nullable().optional(),
    deadlineDate: isoDateSchema.nullable().optional(),
    isTentative: z.boolean().default(false),
    ownerRole: z.string().trim().max(80).nullable().optional(),
    recurrenceRule: z.string().trim().max(160).nullable().optional(),
    notes: z.string().trim().max(1000).nullable().optional(),
  })
  .refine((d) => d.endDate >= d.startDate, {
    message: 'endDate must be on or after startDate',
    path: ['endDate'],
  });
export type CreatePlanningItemInput = z.infer<typeof createPlanningItemSchema>;

export const updatePlanningItemSchema = z
  .object({
    stream: planningStreamSchema.optional(),
    processArea: processAreaSchema.nullable().optional(),
    title: z.string().trim().min(1).max(160).optional(),
    startDate: isoDateSchema.optional(),
    endDate: isoDateSchema.optional(),
    reminderDate: isoDateSchema.nullable().optional(),
    deadlineDate: isoDateSchema.nullable().optional(),
    isTentative: z.boolean().optional(),
    ownerRole: z.string().trim().max(80).nullable().optional(),
    recurrenceRule: z.string().trim().max(160).nullable().optional(),
    notes: z.string().trim().max(1000).nullable().optional(),
  })
  .refine((d) => !(d.startDate && d.endDate && d.endDate < d.startDate), {
    message: 'endDate must be on or after startDate',
    path: ['endDate'],
  });
export type UpdatePlanningItemInput = z.infer<typeof updatePlanningItemSchema>;

export const planningItemSchema = z.object({
  id: uuidSchema,
  workspaceId: uuidSchema,
  stream: planningStreamSchema,
  processArea: processAreaSchema.nullable(),
  title: z.string(),
  startDate: isoDateSchema,
  endDate: isoDateSchema,
  reminderDate: isoDateSchema.nullable(),
  deadlineDate: isoDateSchema.nullable(),
  isTentative: z.boolean(),
  ownerRole: z.string().nullable(),
  recurrenceRule: z.string().nullable(),
  notes: z.string().nullable(),
});
export type PlanningItem = z.infer<typeof planningItemSchema>;

export const workspaceSnapshotSchema = z.object({
  session: sessionInfoSchema,
  teams: z.array(teamSchema),
  people: z.array(personSchema),
  calendars: z.array(holidayCalendarSchema),
  absences: z.array(absenceSchema),
  roleCapacityRules: z.array(roleCapacityRuleSchema),
  deploySlots: z.array(deploySlotSchema),
  planningItems: z.array(planningItemSchema),
});
export type WorkspaceSnapshot = z.infer<typeof workspaceSnapshotSchema>;

// --- Capacity & collision engine requests (work-planner:WORK-PLANNER-U3) ---

/** Longest range one capacity or findings request may cover, in days (two years, both ends). */
export const ENGINE_MAX_RANGE_DAYS = 731;

export const capacityQuerySchema = z
  .object({
    from: isoDateSchema,
    to: isoDateSchema,
    granularity: z.enum(['day', 'week']).default('day'),
  })
  .refine((d) => d.to >= d.from, { message: 'to must be on or after from', path: ['to'] });
export type CapacityQuery = z.infer<typeof capacityQuerySchema>;

export const findingsQuerySchema = z.object({
  from: isoDateSchema.optional(),
  to: isoDateSchema.optional(),
  today: isoDateSchema.optional(),
  horizonDays: z.coerce.number().int().min(1).max(366).default(28),
});
export type FindingsQuery = z.infer<typeof findingsQuerySchema>;

export const leadCandidatesQuerySchema = z.object({
  /** Comma-separated role filter, e.g. `Developer,Infra`. */
  roles: z
    .string()
    .max(400)
    .optional()
    .transform((v) =>
      v
        ? v
            .split(',')
            .map((r) => r.trim())
            .filter((r) => r.length > 0)
        : undefined,
    ),
});

export const rotationRequestSchema = z.object({
  anchorSlotId: uuidSchema,
  teamId: uuidSchema,
  position: z.number().int().min(1).max(52).default(1),
  deploysPerTeam: z.number().int().min(1).max(52).default(4),
});
export type RotationRequestInput = z.infer<typeof rotationRequestSchema>;

// --- .xlsx import (work-planner:WORK-PLANNER-U4) ---

export const XLSX_CONTENT_TYPE =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export const importQuerySchema = z.object({
  /** `preview` parses and reports, writing nothing; `commit` replaces the workspace's records. */
  mode: z.enum(['preview', 'commit']).default('preview'),
  /** Forced on for visitors; only an admin may pass `false`. */
  anonymize: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  targetYear: z.coerce.number().int().min(2000).max(2100).optional(),
});
export type ImportQuery = z.infer<typeof importQuerySchema>;

// --- Annual recurrence & year bootstrap (work-planner:WORK-PLANNER-U6) ---

export const bootstrapYearRequestSchema = z.object({
  year: z.number().int().min(2000).max(2100),
  includePlanningItems: z.boolean().default(true),
  includeDeploySlots: z.boolean().default(true),
  deploysPerTeam: z.number().int().min(1).max(52).default(4),
});
export type BootstrapYearRequest = z.infer<typeof bootstrapYearRequestSchema>;
