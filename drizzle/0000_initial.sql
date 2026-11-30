CREATE TABLE IF NOT EXISTS workspaces (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL,
  name text NOT NULL,
  is_canonical boolean NOT NULL DEFAULT false,
  expires_at timestamptz,
  last_accessed_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS workspaces_slug_uidx ON workspaces (slug);
CREATE UNIQUE INDEX IF NOT EXISTS workspaces_canonical_uidx ON workspaces (is_canonical) WHERE is_canonical = true;
CREATE INDEX IF NOT EXISTS workspaces_expires_at_idx ON workspaces (expires_at);
CREATE INDEX IF NOT EXISTS workspaces_last_accessed_idx ON workspaces (last_accessed_at);

CREATE TABLE IF NOT EXISTS holiday_calendars (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  code text NOT NULL,
  name text NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS holiday_calendars_ws_code_uidx ON holiday_calendars (workspace_id, code);
CREATE INDEX IF NOT EXISTS holiday_calendars_ws_idx ON holiday_calendars (workspace_id);

CREATE TABLE IF NOT EXISTS holiday_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  calendar_id uuid NOT NULL REFERENCES holiday_calendars(id) ON DELETE CASCADE,
  start_date date NOT NULL,
  end_date date NOT NULL,
  name text NOT NULL,
  kind text NOT NULL DEFAULT 'public_holiday',
  CONSTRAINT holiday_entries_date_range_chk CHECK (end_date >= start_date),
  CONSTRAINT holiday_entries_kind_chk CHECK (kind IN ('public_holiday', 'school_break', 'company_bridge'))
);
CREATE INDEX IF NOT EXISTS holiday_entries_cal_dates_idx ON holiday_entries (calendar_id, start_date, end_date);

CREATE TABLE IF NOT EXISTS teams (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name text NOT NULL,
  short_code text NOT NULL,
  color text NOT NULL DEFAULT '#3b82f6',
  participates_in_deploy_rotation boolean NOT NULL DEFAULT false,
  rotation_order integer,
  min_devs_on_deploy integer NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX IF NOT EXISTS teams_ws_name_uidx ON teams (workspace_id, name);
CREATE INDEX IF NOT EXISTS teams_ws_idx ON teams (workspace_id);

CREATE TABLE IF NOT EXISTS people (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  display_name text NOT NULL,
  role text NOT NULL,
  manager_name text,
  calendar_id uuid NOT NULL REFERENCES holiday_calendars(id) ON DELETE RESTRICT,
  active boolean NOT NULL DEFAULT true
);
CREATE INDEX IF NOT EXISTS people_ws_idx ON people (workspace_id);

CREATE TABLE IF NOT EXISTS person_teams (
  person_id uuid NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  team_id uuid NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  weight double precision NOT NULL DEFAULT 1.0,
  PRIMARY KEY (person_id, team_id),
  CONSTRAINT person_teams_weight_chk CHECK (weight > 0 AND weight <= 1)
);
CREATE INDEX IF NOT EXISTS person_teams_team_idx ON person_teams (team_id);

CREATE TABLE IF NOT EXISTS absences (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  person_id uuid NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  start_date date NOT NULL,
  end_date date NOT NULL,
  status text NOT NULL DEFAULT 'confirmed',
  note text,
  CONSTRAINT absences_date_range_chk CHECK (end_date >= start_date),
  CONSTRAINT absences_status_chk CHECK (status IN ('confirmed', 'preliminary', 'half_day', 'parental_leave', 'other_leave'))
);
CREATE INDEX IF NOT EXISTS absences_person_dates_idx ON absences (person_id, start_date, end_date);

CREATE TABLE IF NOT EXISTS role_capacity_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  role text NOT NULL,
  min_available_weekdays integer NOT NULL DEFAULT 0,
  min_available_deploy_days integer NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS role_capacity_rules_ws_role_uidx ON role_capacity_rules (workspace_id, role);
CREATE INDEX IF NOT EXISTS role_capacity_rules_ws_idx ON role_capacity_rules (workspace_id);

CREATE TABLE IF NOT EXISTS deploy_slots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  deploy_date date NOT NULL,
  status text NOT NULL DEFAULT 'deploy',
  lead_team_id uuid REFERENCES teams(id) ON DELETE SET NULL,
  lead_person_id uuid REFERENCES people(id) ON DELETE SET NULL,
  comment text,
  CONSTRAINT deploy_slots_status_chk CHECK (status IN ('deploy', 'no_deploy', 'bugfix_only', 'freeze'))
);
CREATE UNIQUE INDEX IF NOT EXISTS deploy_slots_ws_date_uidx ON deploy_slots (workspace_id, deploy_date);
CREATE INDEX IF NOT EXISTS deploy_slots_ws_idx ON deploy_slots (workspace_id);

CREATE TABLE IF NOT EXISTS planning_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  stream text NOT NULL,
  process_area text,
  title text NOT NULL,
  start_date date NOT NULL,
  end_date date NOT NULL,
  reminder_date date,
  deadline_date date,
  is_tentative boolean NOT NULL DEFAULT false,
  owner_role text,
  recurrence_rule text,
  notes text,
  CONSTRAINT planning_items_date_range_chk CHECK (end_date >= start_date),
  CONSTRAINT planning_items_stream_chk CHECK (stream IN ('demo', 'impacting_event', 'hr', 'ceremony', 'freeze_window', 'release')),
  CONSTRAINT planning_items_process_area_chk CHECK (process_area IS NULL OR process_area IN ('HR', 'WEB', 'EXTERNAL', 'HOLIDAY'))
);
CREATE INDEX IF NOT EXISTS planning_items_ws_dates_idx ON planning_items (workspace_id, start_date, end_date);
