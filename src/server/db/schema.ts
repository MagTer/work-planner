import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  doublePrecision,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

export const workspaces = pgTable(
  'workspaces',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    slug: text('slug').notNull(),
    name: text('name').notNull(),
    isCanonical: boolean('is_canonical').notNull().default(false),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    lastAccessedAt: timestamp('last_accessed_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex('workspaces_slug_uidx').on(t.slug),
    uniqueIndex('workspaces_canonical_uidx')
      .on(t.isCanonical)
      .where(sql`${t.isCanonical} = true`),
    index('workspaces_expires_at_idx').on(t.expiresAt),
    index('workspaces_last_accessed_idx').on(t.lastAccessedAt),
  ],
);

export const holidayCalendars = pgTable(
  'holiday_calendars',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    code: text('code').notNull(),
    name: text('name').notNull(),
  },
  (t) => [
    uniqueIndex('holiday_calendars_ws_code_uidx').on(t.workspaceId, t.code),
    index('holiday_calendars_ws_idx').on(t.workspaceId),
  ],
);

export const holidayEntries = pgTable(
  'holiday_entries',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    calendarId: uuid('calendar_id')
      .notNull()
      .references(() => holidayCalendars.id, { onDelete: 'cascade' }),
    startDate: date('start_date', { mode: 'string' }).notNull(),
    endDate: date('end_date', { mode: 'string' }).notNull(),
    name: text('name').notNull(),
    kind: text('kind').notNull().default('public_holiday'),
  },
  (t) => [
    index('holiday_entries_cal_dates_idx').on(
      t.calendarId,
      t.startDate,
      t.endDate,
    ),
    check('holiday_entries_date_range_chk', sql`${t.endDate} >= ${t.startDate}`),
    check(
      'holiday_entries_kind_chk',
      sql`${t.kind} IN ('public_holiday', 'school_break', 'company_bridge')`,
    ),
  ],
);

export const teams = pgTable(
  'teams',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    shortCode: text('short_code').notNull(),
    color: text('color').notNull().default('#3b82f6'),
    participatesInDeployRotation: boolean('participates_in_deploy_rotation')
      .notNull()
      .default(false),
    rotationOrder: integer('rotation_order'),
    minDevsOnDeploy: integer('min_devs_on_deploy').notNull().default(1),
  },
  (t) => [
    uniqueIndex('teams_ws_name_uidx').on(t.workspaceId, t.name),
    index('teams_ws_idx').on(t.workspaceId),
  ],
);

export const people = pgTable(
  'people',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    displayName: text('display_name').notNull(),
    role: text('role').notNull(),
    managerName: text('manager_name'),
    calendarId: uuid('calendar_id')
      .notNull()
      .references(() => holidayCalendars.id, { onDelete: 'restrict' }),
    active: boolean('active').notNull().default(true),
  },
  (t) => [index('people_ws_idx').on(t.workspaceId)],
);

export const personTeams = pgTable(
  'person_teams',
  {
    personId: uuid('person_id')
      .notNull()
      .references(() => people.id, { onDelete: 'cascade' }),
    teamId: uuid('team_id')
      .notNull()
      .references(() => teams.id, { onDelete: 'cascade' }),
    weight: doublePrecision('weight').notNull().default(1.0),
  },
  (t) => [
    primaryKey({ columns: [t.personId, t.teamId] }),
    index('person_teams_team_idx').on(t.teamId),
    check('person_teams_weight_chk', sql`${t.weight} > 0 AND ${t.weight} <= 1`),
  ],
);

export const absences = pgTable(
  'absences',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    personId: uuid('person_id')
      .notNull()
      .references(() => people.id, { onDelete: 'cascade' }),
    startDate: date('start_date', { mode: 'string' }).notNull(),
    endDate: date('end_date', { mode: 'string' }).notNull(),
    status: text('status').notNull().default('confirmed'),
    note: text('note'),
  },
  (t) => [
    index('absences_person_dates_idx').on(t.personId, t.startDate, t.endDate),
    check('absences_date_range_chk', sql`${t.endDate} >= ${t.startDate}`),
    check(
      'absences_status_chk',
      sql`${t.status} IN ('confirmed', 'preliminary', 'half_day', 'parental_leave', 'other_leave')`,
    ),
  ],
);

export const roleCapacityRules = pgTable(
  'role_capacity_rules',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    role: text('role').notNull(),
    minAvailableWeekdays: integer('min_available_weekdays').notNull().default(0),
    minAvailableDeployDays: integer('min_available_deploy_days')
      .notNull()
      .default(0),
  },
  (t) => [
    uniqueIndex('role_capacity_rules_ws_role_uidx').on(t.workspaceId, t.role),
    index('role_capacity_rules_ws_idx').on(t.workspaceId),
  ],
);

export const deploySlots = pgTable(
  'deploy_slots',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    deployDate: date('deploy_date', { mode: 'string' }).notNull(),
    status: text('status').notNull().default('deploy'),
    leadTeamId: uuid('lead_team_id').references(() => teams.id, {
      onDelete: 'set null',
    }),
    leadPersonId: uuid('lead_person_id').references(() => people.id, {
      onDelete: 'set null',
    }),
    comment: text('comment'),
  },
  (t) => [
    uniqueIndex('deploy_slots_ws_date_uidx').on(t.workspaceId, t.deployDate),
    index('deploy_slots_ws_idx').on(t.workspaceId),
    check(
      'deploy_slots_status_chk',
      sql`${t.status} IN ('deploy', 'no_deploy', 'bugfix_only', 'freeze')`,
    ),
  ],
);

export const planningItems = pgTable(
  'planning_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    stream: text('stream').notNull(),
    processArea: text('process_area'),
    title: text('title').notNull(),
    startDate: date('start_date', { mode: 'string' }).notNull(),
    endDate: date('end_date', { mode: 'string' }).notNull(),
    reminderDate: date('reminder_date', { mode: 'string' }),
    deadlineDate: date('deadline_date', { mode: 'string' }),
    isTentative: boolean('is_tentative').notNull().default(false),
    ownerRole: text('owner_role'),
    recurrenceRule: text('recurrence_rule'),
    notes: text('notes'),
  },
  (t) => [
    index('planning_items_ws_dates_idx').on(
      t.workspaceId,
      t.startDate,
      t.endDate,
    ),
    check('planning_items_date_range_chk', sql`${t.endDate} >= ${t.startDate}`),
    check(
      'planning_items_stream_chk',
      sql`${t.stream} IN ('demo', 'impacting_event', 'hr', 'ceremony', 'freeze_window', 'release')`,
    ),
    check(
      'planning_items_process_area_chk',
      sql`${t.processArea} IS NULL OR ${t.processArea} IN ('HR', 'WEB', 'EXTERNAL', 'HOLIDAY')`,
    ),
  ],
);
