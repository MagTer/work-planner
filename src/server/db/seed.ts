import { eq, sql } from 'drizzle-orm';
import type {
  AbsenceStatus,
  DeployStatus,
  HolidayKind,
  PlanningStream,
  ProcessArea,
} from '../../shared/index.js';
import type { AppDatabase } from './client.js';
import { WORKSPACE_SYNC_LOCK_ID } from './migrate.js';
import {
  absences,
  deploySlots,
  holidayCalendars,
  holidayEntries,
  people,
  personTeams,
  planningItems,
  roleCapacityRules,
  teams,
  workspaces,
} from './schema.js';

export const CANONICAL_WORKSPACE_SLUG = 'canonical';
export const CANONICAL_WORKSPACE_NAME = 'Nordic Digital — Annual Wheel & Ops Demo';

interface SeedCalendar {
  code: string;
  name: string;
  entries: Array<{
    startDate: string;
    endDate: string;
    name: string;
    kind: HolidayKind;
  }>;
}

interface SeedTeam {
  name: string;
  shortCode: string;
  color: string;
  participatesInDeployRotation: boolean;
  rotationOrder: number | null;
  minDevsOnDeploy: number;
}

interface SeedPerson {
  displayName: string;
  role: string;
  managerName: string | null;
  calendarCode: string;
  teams: Array<{ name: string; weight: number }>;
}

interface SeedAbsence {
  personName: string;
  startDate: string;
  endDate: string;
  status: AbsenceStatus;
  note?: string;
}

interface SeedPlanningItem {
  stream: PlanningStream;
  processArea: ProcessArea | null;
  title: string;
  startDate: string;
  endDate: string;
  reminderDate?: string;
  deadlineDate?: string;
  isTentative?: boolean;
  ownerRole?: string;
  recurrenceRule?: string;
  notes?: string;
}

const SEED_CALENDARS: SeedCalendar[] = [
  {
    code: 'SE',
    name: 'Sweden (SE)',
    entries: [
      // 2026 Swedish public holidays
      { startDate: '2026-01-01', endDate: '2026-01-01', name: 'New Year Day', kind: 'public_holiday' },
      { startDate: '2026-01-06', endDate: '2026-01-06', name: 'Epiphany', kind: 'public_holiday' },
      { startDate: '2026-04-03', endDate: '2026-04-03', name: 'Good Friday', kind: 'public_holiday' },
      { startDate: '2026-04-06', endDate: '2026-04-06', name: 'Easter Monday', kind: 'public_holiday' },
      { startDate: '2026-05-01', endDate: '2026-05-01', name: 'May Day', kind: 'public_holiday' },
      { startDate: '2026-05-14', endDate: '2026-05-14', name: 'Ascension Day', kind: 'public_holiday' },
      { startDate: '2026-05-15', endDate: '2026-05-15', name: 'Ascension Bridge Day', kind: 'company_bridge' },
      { startDate: '2026-06-06', endDate: '2026-06-06', name: 'National Day of Sweden', kind: 'public_holiday' },
      { startDate: '2026-06-19', endDate: '2026-06-19', name: 'Midsummer Eve', kind: 'public_holiday' },
      { startDate: '2026-12-24', endDate: '2026-12-24', name: 'Christmas Eve', kind: 'public_holiday' },
      { startDate: '2026-12-25', endDate: '2026-12-25', name: 'Christmas Day', kind: 'public_holiday' },
      { startDate: '2026-12-26', endDate: '2026-12-26', name: 'Boxing Day', kind: 'public_holiday' },
      { startDate: '2026-12-31', endDate: '2026-12-31', name: 'New Year Eve', kind: 'public_holiday' },
      // 2026 Swedish school breaks (informational)
      { startDate: '2026-02-23', endDate: '2026-02-27', name: 'Sport Break (W9)', kind: 'school_break' },
      { startDate: '2026-04-06', endDate: '2026-04-10', name: 'Easter School Break', kind: 'school_break' },
      { startDate: '2026-10-26', endDate: '2026-10-30', name: 'Autumn Break (W44)', kind: 'school_break' },
      // 2027 Swedish public holidays
      { startDate: '2027-01-01', endDate: '2027-01-01', name: 'New Year Day', kind: 'public_holiday' },
      { startDate: '2027-01-06', endDate: '2027-01-06', name: 'Epiphany', kind: 'public_holiday' },
      { startDate: '2027-03-26', endDate: '2027-03-26', name: 'Good Friday', kind: 'public_holiday' },
      { startDate: '2027-03-29', endDate: '2027-03-29', name: 'Easter Monday', kind: 'public_holiday' },
      { startDate: '2027-05-01', endDate: '2027-05-01', name: 'May Day', kind: 'public_holiday' },
      { startDate: '2027-05-06', endDate: '2027-05-06', name: 'Ascension Day', kind: 'public_holiday' },
      { startDate: '2027-06-25', endDate: '2027-06-25', name: 'Midsummer Eve', kind: 'public_holiday' },
      { startDate: '2027-03-01', endDate: '2027-03-05', name: 'Sport Break (W9)', kind: 'school_break' },
    ],
  },
  {
    code: 'DE',
    name: 'Germany (DE)',
    entries: [
      { startDate: '2026-01-01', endDate: '2026-01-01', name: 'Neujahr', kind: 'public_holiday' },
      { startDate: '2026-02-16', endDate: '2026-02-16', name: 'Rosenmontag (Carnival Monday)', kind: 'public_holiday' },
      { startDate: '2026-04-03', endDate: '2026-04-03', name: 'Karfreitag', kind: 'public_holiday' },
      { startDate: '2026-04-06', endDate: '2026-04-06', name: 'Ostermontag', kind: 'public_holiday' },
      { startDate: '2026-05-01', endDate: '2026-05-01', name: 'Tag der Arbeit', kind: 'public_holiday' },
      { startDate: '2026-05-14', endDate: '2026-05-14', name: 'Christi Himmelfahrt', kind: 'public_holiday' },
      { startDate: '2026-05-25', endDate: '2026-05-25', name: 'Pfingstmontag (Whit Monday)', kind: 'public_holiday' },
      { startDate: '2026-06-04', endDate: '2026-06-04', name: 'Fronleichnam (Corpus Christi)', kind: 'public_holiday' },
      { startDate: '2026-10-03', endDate: '2026-10-03', name: 'Tag der Deutschen Einheit', kind: 'public_holiday' },
      { startDate: '2026-12-25', endDate: '2026-12-26', name: 'Weihnachtstage', kind: 'public_holiday' },
      { startDate: '2027-01-01', endDate: '2027-01-01', name: 'Neujahr', kind: 'public_holiday' },
      { startDate: '2027-02-08', endDate: '2027-02-08', name: 'Rosenmontag (Carnival Monday)', kind: 'public_holiday' },
      { startDate: '2027-05-17', endDate: '2027-05-17', name: 'Pfingstmontag (Whit Monday)', kind: 'public_holiday' },
      { startDate: '2027-05-27', endDate: '2027-05-27', name: 'Fronleichnam (Corpus Christi)', kind: 'public_holiday' },
    ],
  },
  {
    code: 'DK',
    name: 'Denmark (DK)',
    entries: [
      { startDate: '2026-01-01', endDate: '2026-01-01', name: 'Nytårsdag', kind: 'public_holiday' },
      { startDate: '2026-04-02', endDate: '2026-04-02', name: 'Skærtorsdag (Maundy Thursday)', kind: 'public_holiday' },
      { startDate: '2026-04-03', endDate: '2026-04-03', name: 'Langfredag', kind: 'public_holiday' },
      { startDate: '2026-04-06', endDate: '2026-04-06', name: 'Anden påskedag', kind: 'public_holiday' },
      { startDate: '2026-05-14', endDate: '2026-05-14', name: 'Kristi himmelfartsdag', kind: 'public_holiday' },
      { startDate: '2026-05-25', endDate: '2026-05-25', name: 'Anden pinsedag', kind: 'public_holiday' },
      { startDate: '2026-06-05', endDate: '2026-06-05', name: 'Grundlovsdag', kind: 'public_holiday' },
      { startDate: '2026-12-25', endDate: '2026-12-26', name: 'Juledage', kind: 'public_holiday' },
      { startDate: '2027-01-01', endDate: '2027-01-01', name: 'Nytårsdag', kind: 'public_holiday' },
      { startDate: '2027-03-25', endDate: '2027-03-25', name: 'Skærtorsdag (Maundy Thursday)', kind: 'public_holiday' },
    ],
  },
  {
    code: 'NO',
    name: 'Norway (NO)',
    entries: [
      { startDate: '2026-01-01', endDate: '2026-01-01', name: 'Første nyttårsdag', kind: 'public_holiday' },
      { startDate: '2026-04-02', endDate: '2026-04-02', name: 'Skjærtorsdag (Maundy Thursday)', kind: 'public_holiday' },
      { startDate: '2026-04-03', endDate: '2026-04-03', name: 'Langfredag', kind: 'public_holiday' },
      { startDate: '2026-04-06', endDate: '2026-04-06', name: 'Andre påskedag', kind: 'public_holiday' },
      { startDate: '2026-05-01', endDate: '2026-05-01', name: 'Arbeidernes dag', kind: 'public_holiday' },
      { startDate: '2026-05-14', endDate: '2026-05-14', name: 'Kristi himmelfartsdag', kind: 'public_holiday' },
      { startDate: '2026-05-17', endDate: '2026-05-17', name: 'Grunnlovsdag', kind: 'public_holiday' },
      { startDate: '2026-05-25', endDate: '2026-05-25', name: 'Andre pinsedag', kind: 'public_holiday' },
      { startDate: '2026-12-25', endDate: '2026-12-26', name: 'Juledager', kind: 'public_holiday' },
      { startDate: '2027-01-01', endDate: '2027-01-01', name: 'Første nyttårsdag', kind: 'public_holiday' },
      { startDate: '2027-05-17', endDate: '2027-05-17', name: 'Grunnlovsdag', kind: 'public_holiday' },
    ],
  },
  {
    code: 'IN',
    name: 'India (IN)',
    entries: [
      { startDate: '2026-01-26', endDate: '2026-01-26', name: 'Republic Day', kind: 'public_holiday' },
      { startDate: '2026-03-04', endDate: '2026-03-04', name: 'Holi', kind: 'public_holiday' },
      { startDate: '2026-08-15', endDate: '2026-08-15', name: 'Independence Day', kind: 'public_holiday' },
      { startDate: '2026-10-02', endDate: '2026-10-02', name: 'Gandhi Jayanti', kind: 'public_holiday' },
      { startDate: '2026-11-08', endDate: '2026-11-08', name: 'Diwali', kind: 'public_holiday' },
      { startDate: '2026-12-25', endDate: '2026-12-25', name: 'Christmas Day', kind: 'public_holiday' },
      { startDate: '2027-01-26', endDate: '2027-01-26', name: 'Republic Day', kind: 'public_holiday' },
      { startDate: '2027-03-22', endDate: '2027-03-22', name: 'Holi', kind: 'public_holiday' },
    ],
  },
];

const SEED_TEAMS: SeedTeam[] = [
  { name: 'Platform', shortCode: 'PLT', color: '#2563eb', participatesInDeployRotation: true, rotationOrder: 1, minDevsOnDeploy: 2 },
  { name: 'Guide & Find', shortCode: 'GNF', color: '#0891b2', participatesInDeployRotation: true, rotationOrder: 2, minDevsOnDeploy: 2 },
  { name: 'Walter', shortCode: 'WLT', color: '#7c3aed', participatesInDeployRotation: true, rotationOrder: 3, minDevsOnDeploy: 2 },
  { name: 'Engage', shortCode: 'ENG', color: '#db2777', participatesInDeployRotation: true, rotationOrder: 4, minDevsOnDeploy: 2 },
  { name: 'Identity', shortCode: 'IDN', color: '#ea580c', participatesInDeployRotation: true, rotationOrder: 5, minDevsOnDeploy: 2 },
  { name: 'OtD', shortCode: 'OTD', color: '#059669', participatesInDeployRotation: false, rotationOrder: null, minDevsOnDeploy: 1 },
  { name: 'Common', shortCode: 'CMN', color: '#475569', participatesInDeployRotation: false, rotationOrder: null, minDevsOnDeploy: 0 },
  { name: 'DEXI', shortCode: 'DXI', color: '#0d9488', participatesInDeployRotation: false, rotationOrder: null, minDevsOnDeploy: 0 },
  { name: 'CRM', shortCode: 'CRM', color: '#d97706', participatesInDeployRotation: false, rotationOrder: null, minDevsOnDeploy: 0 },
  { name: 'CCM', shortCode: 'CCM', color: '#65a30d', participatesInDeployRotation: false, rotationOrder: null, minDevsOnDeploy: 0 },
  { name: 'Marketing Automation', shortCode: 'MKT', color: '#e11d48', participatesInDeployRotation: false, rotationOrder: null, minDevsOnDeploy: 0 },
  { name: 'B2B', shortCode: 'B2B', color: '#4f46e5', participatesInDeployRotation: false, rotationOrder: null, minDevsOnDeploy: 0 },
];

// 54 completely synthetic people matching the F1 role distribution:
// Developer(17), PO(12), Manager(6), BA(5), Infra(4), Other(3), UX(2), Support(2),
// A/B-test(1), Analysis(1), GA Tracking(1) = 54.
const SEED_PEOPLE: SeedPerson[] = [
  // Managers (6) — cross-team (no single team)
  { displayName: 'Astrid Lindholm', role: 'Manager', managerName: null, calendarCode: 'SE', teams: [] },
  { displayName: 'Henrik Sjöberg', role: 'Manager', managerName: 'Astrid Lindholm', calendarCode: 'SE', teams: [] },
  { displayName: 'Maja Engström', role: 'Manager', managerName: 'Astrid Lindholm', calendarCode: 'SE', teams: [] },
  { displayName: 'Katrin Hoffmann', role: 'Manager', managerName: 'Astrid Lindholm', calendarCode: 'DE', teams: [] },
  { displayName: 'Mikkel Sørensen', role: 'Manager', managerName: 'Astrid Lindholm', calendarCode: 'DK', teams: [] },
  { displayName: 'Siri Solberg', role: 'Manager', managerName: 'Astrid Lindholm', calendarCode: 'NO', teams: [] },

  // Developers (17)
  { displayName: 'Oskar Nyström', role: 'Developer', managerName: 'Henrik Sjöberg', calendarCode: 'SE', teams: [{ name: 'Platform', weight: 1.0 }] },
  { displayName: 'Klara Ekberg', role: 'Developer', managerName: 'Henrik Sjöberg', calendarCode: 'SE', teams: [{ name: 'Platform', weight: 1.0 }] },
  { displayName: 'Lukas Bergqvist', role: 'Developer', managerName: 'Henrik Sjöberg', calendarCode: 'DE', teams: [{ name: 'Platform', weight: 1.0 }] },
  { displayName: 'Aarav Kulkarni', role: 'Developer', managerName: 'Henrik Sjöberg', calendarCode: 'IN', teams: [{ name: 'Platform', weight: 0.5 }, { name: 'OtD', weight: 0.5 }] },

  { displayName: 'Freja Holm', role: 'Developer', managerName: 'Maja Engström', calendarCode: 'SE', teams: [{ name: 'Guide & Find', weight: 1.0 }] },
  { displayName: 'Viktor Sandberg', role: 'Developer', managerName: 'Maja Engström', calendarCode: 'SE', teams: [{ name: 'Guide & Find', weight: 1.0 }] },
  { displayName: 'Nora Lindgren', role: 'Developer', managerName: 'Maja Engström', calendarCode: 'NO', teams: [{ name: 'Guide & Find', weight: 1.0 }] },

  { displayName: 'Emil Forsberg', role: 'Developer', managerName: 'Katrin Hoffmann', calendarCode: 'SE', teams: [{ name: 'Walter', weight: 1.0 }] },
  { displayName: 'Tobias Richter', role: 'Developer', managerName: 'Katrin Hoffmann', calendarCode: 'DE', teams: [{ name: 'Walter', weight: 1.0 }] },
  { displayName: 'Priya Menon', role: 'Developer', managerName: 'Katrin Hoffmann', calendarCode: 'IN', teams: [{ name: 'Walter', weight: 1.0 }] },

  { displayName: 'Alva Sundström', role: 'Developer', managerName: 'Maja Engström', calendarCode: 'SE', teams: [{ name: 'Engage', weight: 1.0 }] },
  { displayName: 'Kasper Madsen', role: 'Developer', managerName: 'Mikkel Sørensen', calendarCode: 'DK', teams: [{ name: 'Engage', weight: 1.0 }] },
  { displayName: 'Linnea Åkerman', role: 'Developer', managerName: 'Maja Engström', calendarCode: 'SE', teams: [{ name: 'Engage', weight: 0.5 }, { name: 'Guide & Find', weight: 0.5 }] },

  { displayName: 'Elias Wallin', role: 'Developer', managerName: 'Henrik Sjöberg', calendarCode: 'SE', teams: [{ name: 'Identity', weight: 1.0 }] },
  { displayName: 'Jonas Becker', role: 'Developer', managerName: 'Katrin Hoffmann', calendarCode: 'DE', teams: [{ name: 'Identity', weight: 1.0 }] },
  { displayName: 'Ida Strand', role: 'Developer', managerName: 'Henrik Sjöberg', calendarCode: 'SE', teams: [{ name: 'Identity', weight: 1.0 }] },

  { displayName: 'Rohan Deshmukh', role: 'Developer', managerName: 'Siri Solberg', calendarCode: 'IN', teams: [{ name: 'B2B', weight: 1.0 }] },

  // Infra (4)
  { displayName: 'Filip Lundqvist', role: 'Infra', managerName: 'Henrik Sjöberg', calendarCode: 'SE', teams: [{ name: 'Platform', weight: 1.0 }] },
  { displayName: 'Hannah Krüger', role: 'Infra', managerName: 'Katrin Hoffmann', calendarCode: 'DE', teams: [{ name: 'Common', weight: 1.0 }] },
  { displayName: 'Mads Lind', role: 'Infra', managerName: 'Mikkel Sørensen', calendarCode: 'DK', teams: [{ name: 'Platform', weight: 0.5 }, { name: 'OtD', weight: 0.5 }] },
  { displayName: 'Stian Bakke', role: 'Infra', managerName: 'Siri Solberg', calendarCode: 'NO', teams: [{ name: 'Common', weight: 1.0 }] },

  // Support (2)
  { displayName: 'Ebba Norberg', role: 'Support', managerName: 'Henrik Sjöberg', calendarCode: 'SE', teams: [{ name: 'Common', weight: 1.0 }] },
  { displayName: 'Niklas Hedlund', role: 'Support', managerName: 'Henrik Sjöberg', calendarCode: 'SE', teams: [{ name: 'Common', weight: 1.0 }] },

  // PO (12)
  { displayName: 'Sofia Blomqvist', role: 'PO', managerName: 'Maja Engström', calendarCode: 'SE', teams: [{ name: 'Platform', weight: 1.0 }] },
  { displayName: 'Gustav Dahl', role: 'PO', managerName: 'Maja Engström', calendarCode: 'SE', teams: [{ name: 'Guide & Find', weight: 1.0 }] },
  { displayName: 'Clara Vogel', role: 'PO', managerName: 'Katrin Hoffmann', calendarCode: 'DE', teams: [{ name: 'Walter', weight: 1.0 }] },
  { displayName: 'Signe Krogh', role: 'PO', managerName: 'Mikkel Sørensen', calendarCode: 'DK', teams: [{ name: 'Engage', weight: 1.0 }] },
  { displayName: 'Anton Holmberg', role: 'PO', managerName: 'Henrik Sjöberg', calendarCode: 'SE', teams: [{ name: 'Identity', weight: 1.0 }] },
  { displayName: 'Ingrid Haugen', role: 'PO', managerName: 'Siri Solberg', calendarCode: 'NO', teams: [{ name: 'OtD', weight: 1.0 }] },
  { displayName: 'Hanna Viklund', role: 'PO', managerName: 'Maja Engström', calendarCode: 'SE', teams: [{ name: 'DEXI', weight: 1.0 }] },
  { displayName: 'Martin Lind', role: 'PO', managerName: 'Maja Engström', calendarCode: 'SE', teams: [{ name: 'CRM', weight: 1.0 }] },
  { displayName: 'Julia Falk', role: 'PO', managerName: 'Katrin Hoffmann', calendarCode: 'DE', teams: [{ name: 'CCM', weight: 1.0 }] },
  { displayName: 'Sofie Nørgaard', role: 'PO', managerName: 'Mikkel Sørensen', calendarCode: 'DK', teams: [{ name: 'Marketing Automation', weight: 1.0 }] },
  { displayName: 'Anders Brekke', role: 'PO', managerName: 'Siri Solberg', calendarCode: 'NO', teams: [{ name: 'B2B', weight: 1.0 }] },
  { displayName: 'Meera Nair', role: 'PO', managerName: 'Astrid Lindholm', calendarCode: 'IN', teams: [{ name: 'Common', weight: 1.0 }] },

  // BA (5) — 2 cross-team (no team), 3 embedded
  { displayName: 'Isak Björk', role: 'BA', managerName: 'Astrid Lindholm', calendarCode: 'SE', teams: [] },
  { displayName: 'Lena Schuster', role: 'BA', managerName: 'Katrin Hoffmann', calendarCode: 'DE', teams: [] },
  { displayName: 'Axel Östberg', role: 'BA', managerName: 'Maja Engström', calendarCode: 'SE', teams: [{ name: 'CRM', weight: 1.0 }] },
  { displayName: 'Thea Nygaard', role: 'BA', managerName: 'Siri Solberg', calendarCode: 'NO', teams: [{ name: 'DEXI', weight: 1.0 }] },
  { displayName: 'Devika Sharma', role: 'BA', managerName: 'Mikkel Sørensen', calendarCode: 'IN', teams: [{ name: 'B2B', weight: 1.0 }] },

  // UX (2) — one split team
  { displayName: 'Elsa Söderberg', role: 'UX', managerName: 'Maja Engström', calendarCode: 'SE', teams: [{ name: 'Engage', weight: 0.5 }, { name: 'Guide & Find', weight: 0.5 }] },
  { displayName: 'Frederik Møller', role: 'UX', managerName: 'Mikkel Sørensen', calendarCode: 'DK', teams: [{ name: 'Walter', weight: 1.0 }] },

  // Other (3)
  { displayName: 'Karin Lindström', role: 'Other', managerName: 'Astrid Lindholm', calendarCode: 'SE', teams: [{ name: 'Common', weight: 1.0 }] },
  { displayName: 'Pelle Sandin', role: 'Other', managerName: 'Henrik Sjöberg', calendarCode: 'SE', teams: [{ name: 'CCM', weight: 1.0 }] },
  { displayName: 'Nadia Al-Mansoor', role: 'Other', managerName: 'Katrin Hoffmann', calendarCode: 'DE', teams: [{ name: 'OtD', weight: 1.0 }] },

  // A/B-test (1), Analysis (1), GA Tracking (1)
  { displayName: 'Wilma Berg', role: 'A/B-test', managerName: 'Maja Engström', calendarCode: 'SE', teams: [{ name: 'Engage', weight: 1.0 }] },
  { displayName: 'Arvid Lund', role: 'Analysis', managerName: 'Maja Engström', calendarCode: 'SE', teams: [{ name: 'DEXI', weight: 1.0 }] },
  { displayName: 'Tove Håkansson', role: 'GA Tracking', managerName: 'Maja Engström', calendarCode: 'SE', teams: [{ name: 'Marketing Automation', weight: 1.0 }] },
];

const SEED_ROLE_RULES = [
  { role: 'Infra', minAvailableWeekdays: 2, minAvailableDeployDays: 2 },
  { role: 'Support', minAvailableWeekdays: 1, minAvailableDeployDays: 1 },
  { role: 'Developer', minAvailableWeekdays: 8, minAvailableDeployDays: 10 },
];

const SEED_ABSENCES: SeedAbsence[] = [
  // Planted collision cases around Dec 2026 (immediately visible near 2026-11-30)
  // 1) Assigned Deploy Lead absent on 2026-12-08 deploy day
  { personName: 'Oskar Nyström', startDate: '2026-12-07', endDate: '2026-12-11', status: 'confirmed', note: 'Winter trip' },
  // 2) Active Deploy Lead Team (Platform) low capacity on 2026-12-08 (confirmed + preliminary)
  { personName: 'Klara Ekberg', startDate: '2026-12-08', endDate: '2026-12-09', status: 'preliminary', note: 'Pending conference travel' },
  { personName: 'Lukas Bergqvist', startDate: '2026-12-08', endDate: '2026-12-08', status: 'half_day', note: 'Afternoon appointment' },
  // 3) Role floor breach (Support drops to 0/2 on 2026-12-15; Infra drops to 1/4 on 2026-12-15)
  { personName: 'Ebba Norberg', startDate: '2026-12-14', endDate: '2026-12-18', status: 'confirmed', note: 'Early Christmas leave' },
  { personName: 'Niklas Hedlund', startDate: '2026-12-15', endDate: '2026-12-16', status: 'confirmed', note: 'Personal leave' },
  { personName: 'Filip Lundqvist', startDate: '2026-12-14', endDate: '2026-12-18', status: 'confirmed', note: 'Vacation' },
  { personName: 'Hannah Krüger', startDate: '2026-12-14', endDate: '2026-12-18', status: 'confirmed', note: 'Urlaub' },
  { personName: 'Mads Lind', startDate: '2026-12-15', endDate: '2026-12-17', status: 'preliminary', note: 'Tentative days off' },

  // Parental leave span
  { personName: 'Ida Strand', startDate: '2026-10-05', endDate: '2027-01-29', status: 'parental_leave', note: 'FL' },
  { personName: 'Emil Forsberg', startDate: '2027-02-01', endDate: '2027-04-30', status: 'parental_leave', note: 'FL' },

  // Summer 2026 squeeze (W28–W31)
  { personName: 'Oskar Nyström', startDate: '2026-07-06', endDate: '2026-07-31', status: 'confirmed', note: 'Summer vacation' },
  { personName: 'Klara Ekberg', startDate: '2026-07-13', endDate: '2026-08-07', status: 'confirmed', note: 'Summer vacation' },
  { personName: 'Freja Holm', startDate: '2026-07-06', endDate: '2026-07-24', status: 'confirmed', note: 'Summer vacation' },
  { personName: 'Viktor Sandberg', startDate: '2026-07-13', endDate: '2026-07-31', status: 'confirmed', note: 'Summer vacation' },
  { personName: 'Nora Lindgren', startDate: '2026-07-20', endDate: '2026-08-07', status: 'preliminary', note: 'Tentative summer' },
  { personName: 'Alva Sundström', startDate: '2026-07-06', endDate: '2026-07-31', status: 'confirmed', note: 'Summer vacation' },
  { personName: 'Linnea Åkerman', startDate: '2026-07-13', endDate: '2026-07-31', status: 'confirmed', note: 'Summer vacation' },
  { personName: 'Elias Wallin', startDate: '2026-07-06', endDate: '2026-07-24', status: 'confirmed', note: 'Summer vacation' },
  { personName: 'Filip Lundqvist', startDate: '2026-07-13', endDate: '2026-07-31', status: 'confirmed', note: 'Summer vacation' },
  { personName: 'Stian Bakke', startDate: '2026-07-13', endDate: '2026-07-24', status: 'confirmed', note: 'Ferie' },
  { personName: 'Ebba Norberg', startDate: '2026-07-06', endDate: '2026-07-24', status: 'confirmed', note: 'Summer vacation' },

  // Christmas / New Year 2026-2027 wave
  { personName: 'Freja Holm', startDate: '2026-12-21', endDate: '2027-01-05', status: 'confirmed', note: 'Christmas break' },
  { personName: 'Alva Sundström', startDate: '2026-12-21', endDate: '2027-01-04', status: 'confirmed', note: 'Christmas break' },
  { personName: 'Elias Wallin', startDate: '2026-12-22', endDate: '2027-01-05', status: 'confirmed', note: 'Christmas break' },
  { personName: 'Tobias Richter', startDate: '2026-12-23', endDate: '2027-01-04', status: 'confirmed', note: 'Weihnachten' },
  { personName: 'Kasper Madsen', startDate: '2026-12-21', endDate: '2026-12-30', status: 'preliminary', note: 'Pending holiday dates' },
  { personName: 'Elsa Söderberg', startDate: '2026-12-21', endDate: '2027-01-06', status: 'confirmed', note: 'Christmas break' },

  // Early 2027 sport break & Q1 planning
  { personName: 'Viktor Sandberg', startDate: '2027-03-01', endDate: '2027-03-05', status: 'preliminary', note: 'Sportlov' },
  { personName: 'Sofia Blomqvist', startDate: '2027-03-01', endDate: '2027-03-05', status: 'confirmed', note: 'Sportlov' },
  { personName: 'Aarav Kulkarni', startDate: '2027-01-18', endDate: '2027-01-22', status: 'other_leave', note: 'Training week' },
];

const SEED_PLANNING_ITEMS: SeedPlanningItem[] = [
  // Annual wheel HR processes (Q1–Q4 2026 & Q1–Q2 2027)
  {
    stream: 'hr',
    processArea: 'HR',
    title: 'Q1 Performance Dialogues, Target Setting & Development Plans',
    startDate: '2026-01-12',
    endDate: '2026-03-27',
    reminderDate: '2026-01-12',
    deadlineDate: '2026-03-27',
    ownerRole: 'Manager',
    recurrenceRule: 'ANNUAL:Q1',
    notes: 'Annual target setting and individual development plans.',
  },
  {
    stream: 'hr',
    processArea: 'HR',
    title: 'Salary Review Cycle',
    startDate: '2026-02-02',
    endDate: '2026-03-31',
    reminderDate: '2026-02-09',
    deadlineDate: '2026-03-20',
    ownerRole: 'Manager',
    recurrenceRule: 'ANNUAL:FEB-MAR',
  },
  {
    stream: 'hr',
    processArea: 'HR',
    title: 'Summer Vacation Planning',
    startDate: '2026-04-06',
    endDate: '2026-05-15',
    reminderDate: '2026-04-06',
    deadlineDate: '2026-05-15',
    ownerRole: 'Manager',
    recurrenceRule: 'ANNUAL:APR-MAY',
    notes: 'Enter summer vacation schedule ahead of summer deploy schedule sign-off.',
  },
  {
    stream: 'hr',
    processArea: 'HR',
    title: 'Q2 Succession Reviews',
    startDate: '2026-04-13',
    endDate: '2026-06-12',
    reminderDate: '2026-04-20',
    deadlineDate: '2026-06-05',
    ownerRole: 'Manager',
    recurrenceRule: 'ANNUAL:Q2',
  },
  {
    stream: 'hr',
    processArea: 'HR',
    title: 'Q3 Mid-Year Review',
    startDate: '2026-08-17',
    endDate: '2026-09-25',
    reminderDate: '2026-08-24',
    deadlineDate: '2026-09-25',
    ownerRole: 'Manager',
    recurrenceRule: 'ANNUAL:Q3',
  },
  {
    stream: 'hr',
    processArea: 'HR',
    title: 'Q4 Feedback, Evaluation & Potential Assessment',
    startDate: '2026-10-19',
    endDate: '2026-12-18',
    reminderDate: '2026-11-16',
    deadlineDate: '2026-12-18',
    ownerRole: 'Manager',
    recurrenceRule: 'ANNUAL:Q4',
    notes: 'Active reminder in late Nov / Dec before year-end close.',
  },
  {
    stream: 'hr',
    processArea: 'HR',
    title: 'Christmas Holiday & Deploy Schedule Sign-off',
    startDate: '2026-11-16',
    endDate: '2026-12-11',
    reminderDate: '2026-11-23',
    deadlineDate: '2026-12-11',
    ownerRole: 'PO',
    recurrenceRule: 'ANNUAL:NOV-DEC',
    notes: 'Confirm holiday coverage and Christmas freeze dates.',
  },
  {
    stream: 'hr',
    processArea: 'HR',
    title: 'Q1 2027 Performance Dialogues & Target Setting',
    startDate: '2027-01-11',
    endDate: '2027-03-26',
    reminderDate: '2027-01-11',
    deadlineDate: '2027-03-26',
    ownerRole: 'Manager',
    recurrenceRule: 'ANNUAL:Q1',
  },

  // External & platform releases (CoroPak: first weekday in March/October, EBP)
  {
    stream: 'release',
    processArea: 'EXTERNAL',
    title: 'CoroPak Spring Release',
    startDate: '2026-03-02',
    endDate: '2026-03-03',
    reminderDate: '2026-02-16',
    deadlineDate: '2026-03-02',
    ownerRole: 'PO',
    recurrenceRule: 'FIRST_WEEKDAY:03',
  },
  {
    stream: 'release',
    processArea: 'EXTERNAL',
    title: 'EBP Platform Release Q2',
    startDate: '2026-05-19',
    endDate: '2026-05-20',
    ownerRole: 'Infra',
  },
  {
    stream: 'release',
    processArea: 'EXTERNAL',
    title: 'CoroPak Autumn Release',
    startDate: '2026-10-01',
    endDate: '2026-10-02',
    reminderDate: '2026-09-17',
    deadlineDate: '2026-10-01',
    ownerRole: 'PO',
    recurrenceRule: 'FIRST_WEEKDAY:10',
  },
  {
    // Planted deploy-event collision on Tuesday 2026-12-01!
    stream: 'release',
    processArea: 'EXTERNAL',
    title: 'EBP Platform Release Q4',
    startDate: '2026-12-01',
    endDate: '2026-12-02',
    reminderDate: '2026-11-24',
    deadlineDate: '2026-12-01',
    ownerRole: 'Infra',
    notes: 'High-impact external platform rollout overlapping Tuesday deploy slot.',
  },
  {
    stream: 'release',
    processArea: 'EXTERNAL',
    title: 'CoroPak Spring Release 2027',
    startDate: '2027-03-01',
    endDate: '2027-03-02',
    reminderDate: '2027-02-15',
    deadlineDate: '2027-03-01',
    ownerRole: 'PO',
    recurrenceRule: 'FIRST_WEEKDAY:03',
  },

  // Impacting events (multi-day spans — never duplicated row-by-row!)
  { stream: 'impacting_event', processArea: 'WEB', title: 'Roadmap Fusion #1', startDate: '2026-02-09', endDate: '2026-02-12', ownerRole: 'PO' },
  { stream: 'impacting_event', processArea: 'WEB', title: 'Dev Meet #1', startDate: '2026-03-18', endDate: '2026-03-19', ownerRole: 'Developer' },
  { stream: 'impacting_event', processArea: 'WEB', title: 'Roadmap Fusion #2', startDate: '2026-05-04', endDate: '2026-05-07', ownerRole: 'PO' },
  { stream: 'impacting_event', processArea: 'WEB', title: 'Skills & Security Days', startDate: '2026-06-09', endDate: '2026-06-10', ownerRole: 'Developer' },
  { stream: 'impacting_event', processArea: 'WEB', title: 'Roadmap Fusion #3', startDate: '2026-09-07', endDate: '2026-09-10', ownerRole: 'PO' },
  { stream: 'impacting_event', processArea: 'WEB', title: 'TechX Hackathon', startDate: '2026-10-14', endDate: '2026-10-16', ownerRole: 'Developer' },
  {
    // Planted second collision: Innovation week spanning Tuesday 2026-12-08
    stream: 'impacting_event',
    processArea: 'WEB',
    title: 'Innovation Week',
    startDate: '2026-12-07',
    endDate: '2026-12-10',
    ownerRole: 'Developer',
    notes: 'Cross-team innovation sprint.',
  },
  { stream: 'impacting_event', processArea: 'WEB', title: 'Roadmap Fusion #4', startDate: '2027-02-08', endDate: '2027-02-11', isTentative: true, ownerRole: 'PO' },
  { stream: 'impacting_event', processArea: 'WEB', title: 'Monitoring Days', startDate: '2027-04-14', endDate: '2027-04-15', isTentative: true, ownerRole: 'Infra' },

  // Freeze windows
  { stream: 'freeze_window', processArea: 'HOLIDAY', title: 'Summer Deploy Pause (Bugfix Only)', startDate: '2026-07-06', endDate: '2026-08-02', ownerRole: 'Manager' },
  { stream: 'freeze_window', processArea: 'HOLIDAY', title: 'Christmas & New Year Freeze', startDate: '2026-12-21', endDate: '2027-01-06', ownerRole: 'Manager' },

  // Monthly Wednesday Demos & Recurring Ceremonies (selected key dates 2026–2027)
  { stream: 'demo', processArea: 'WEB', title: 'Monthly Demo & Retro — Jan', startDate: '2026-01-28', endDate: '2026-01-28', recurrenceRule: 'MONTHLY:LAST_WED', ownerRole: 'PO' },
  { stream: 'demo', processArea: 'WEB', title: 'Monthly Demo & Retro — Feb', startDate: '2026-02-25', endDate: '2026-02-25', recurrenceRule: 'MONTHLY:LAST_WED', ownerRole: 'PO' },
  { stream: 'demo', processArea: 'WEB', title: 'Monthly Demo & Retro — Mar', startDate: '2026-03-25', endDate: '2026-03-25', recurrenceRule: 'MONTHLY:LAST_WED', ownerRole: 'PO' },
  { stream: 'demo', processArea: 'WEB', title: 'Monthly Demo & Retro — Apr', startDate: '2026-04-29', endDate: '2026-04-29', recurrenceRule: 'MONTHLY:LAST_WED', ownerRole: 'PO' },
  { stream: 'demo', processArea: 'WEB', title: 'Monthly Demo & Retro — May', startDate: '2026-05-27', endDate: '2026-05-27', recurrenceRule: 'MONTHLY:LAST_WED', ownerRole: 'PO' },
  { stream: 'demo', processArea: 'WEB', title: 'Monthly Demo & Retro — Jun', startDate: '2026-06-24', endDate: '2026-06-24', recurrenceRule: 'MONTHLY:LAST_WED', ownerRole: 'PO' },
  { stream: 'demo', processArea: 'WEB', title: 'Monthly Demo & Retro — Aug', startDate: '2026-08-26', endDate: '2026-08-26', recurrenceRule: 'MONTHLY:LAST_WED', ownerRole: 'PO' },
  { stream: 'demo', processArea: 'WEB', title: 'Monthly Demo & Retro — Sep', startDate: '2026-09-30', endDate: '2026-09-30', recurrenceRule: 'MONTHLY:LAST_WED', ownerRole: 'PO' },
  { stream: 'demo', processArea: 'WEB', title: 'Monthly Demo & Retro — Oct', startDate: '2026-10-28', endDate: '2026-10-28', recurrenceRule: 'MONTHLY:LAST_WED', ownerRole: 'PO' },
  { stream: 'demo', processArea: 'WEB', title: 'Monthly Demo & Retro — Nov', startDate: '2026-11-25', endDate: '2026-11-25', recurrenceRule: 'MONTHLY:LAST_WED', ownerRole: 'PO' },
  { stream: 'demo', processArea: 'WEB', title: 'Monthly Demo & Retro — Dec', startDate: '2026-12-16', endDate: '2026-12-16', ownerRole: 'PO', notes: 'Moved earlier ahead of Christmas holiday break' },
  { stream: 'demo', processArea: 'WEB', title: 'Monthly Demo & Retro — Jan 2027', startDate: '2027-01-27', endDate: '2027-01-27', recurrenceRule: 'MONTHLY:LAST_WED', ownerRole: 'PO' },
  { stream: 'demo', processArea: 'WEB', title: 'Monthly Demo & Retro — Feb 2027', startDate: '2027-02-24', endDate: '2027-02-24', recurrenceRule: 'MONTHLY:LAST_WED', ownerRole: 'PO' },

  { stream: 'ceremony', processArea: 'HR', title: 'QPulse Survey', startDate: '2026-12-03', endDate: '2026-12-04', recurrenceRule: 'MONTHLY:FIRST_THU', ownerRole: 'Manager' },
  { stream: 'ceremony', processArea: 'WEB', title: 'Kompetensfika', startDate: '2026-12-04', endDate: '2026-12-04', recurrenceRule: 'BIWEEKLY:FRI', ownerRole: 'Developer' },
  { stream: 'ceremony', processArea: 'HR', title: 'Department Meeting', startDate: '2026-12-10', endDate: '2026-12-10', recurrenceRule: 'MONTHLY:SECOND_THU', ownerRole: 'Manager' },
];

function generateTuesdays(startIso: string, endIso: string): string[] {
  const result: string[] = [];
  const cur = new Date(`${startIso}T00:00:00Z`);
  const end = new Date(`${endIso}T00:00:00Z`);
  while (cur.getUTCDay() !== 2) {
    cur.setUTCDate(cur.getUTCDate() + 1);
  }
  while (cur <= end) {
    result.push(cur.toISOString().slice(0, 10));
    cur.setUTCDate(cur.getUTCDate() + 7);
  }
  return result;
}

const DEFAULT_LEAD_BY_TEAM: Record<string, string> = {
  Platform: 'Oskar Nyström',
  'Guide & Find': 'Freja Holm',
  Walter: 'Emil Forsberg',
  Engage: 'Alva Sundström',
  Identity: 'Elias Wallin',
};

async function populateWorkspace(db: AppDatabase, workspaceId: string): Promise<void> {
  // 1. Holiday calendars & entries
  const calendarIdByCode = new Map<string, string>();
  for (const cal of SEED_CALENDARS) {
    const [insertedCal] = await db
      .insert(holidayCalendars)
      .values({ workspaceId, code: cal.code, name: cal.name })
      .returning({ id: holidayCalendars.id });
    if (!insertedCal) throw new Error(`Failed to insert calendar ${cal.code}`);
    calendarIdByCode.set(cal.code, insertedCal.id);

    if (cal.entries.length > 0) {
      await db.insert(holidayEntries).values(
        cal.entries.map((e) => ({
          calendarId: insertedCal.id,
          startDate: e.startDate,
          endDate: e.endDate,
          name: e.name,
          kind: e.kind,
        })),
      );
    }
  }

  // 2. Teams
  const teamIdByName = new Map<string, string>();
  const insertedTeams = await db
    .insert(teams)
    .values(
      SEED_TEAMS.map((t) => ({
        workspaceId,
        name: t.name,
        shortCode: t.shortCode,
        color: t.color,
        participatesInDeployRotation: t.participatesInDeployRotation,
        rotationOrder: t.rotationOrder,
        minDevsOnDeploy: t.minDevsOnDeploy,
      })),
    )
    .returning({ id: teams.id, name: teams.name });

  for (const t of insertedTeams) {
    teamIdByName.set(t.name, t.id);
  }

  // 3. People & split team memberships
  const personIdByName = new Map<string, string>();
  const insertedPeople = await db
    .insert(people)
    .values(
      SEED_PEOPLE.map((p) => {
        const calendarId = calendarIdByCode.get(p.calendarCode);
        if (!calendarId) throw new Error(`Unknown calendar ${p.calendarCode}`);
        return {
          workspaceId,
          displayName: p.displayName,
          role: p.role,
          managerName: p.managerName,
          calendarId,
          active: true,
        };
      }),
    )
    .returning({ id: people.id, displayName: people.displayName });

  for (const p of insertedPeople) {
    personIdByName.set(p.displayName, p.id);
  }

  const membershipRows: Array<{ personId: string; teamId: string; weight: number }> = [];
  for (const p of SEED_PEOPLE) {
    const personId = personIdByName.get(p.displayName);
    if (!personId) continue;
    for (const tm of p.teams) {
      const teamId = teamIdByName.get(tm.name);
      if (!teamId) throw new Error(`Unknown team ${tm.name}`);
      membershipRows.push({ personId, teamId, weight: tm.weight });
    }
  }
  if (membershipRows.length > 0) {
    await db.insert(personTeams).values(membershipRows);
  }

  // 4. Role capacity rules
  await db.insert(roleCapacityRules).values(
    SEED_ROLE_RULES.map((r) => ({
      workspaceId,
      role: r.role,
      minAvailableWeekdays: r.minAvailableWeekdays,
      minAvailableDeployDays: r.minAvailableDeployDays,
    })),
  );

  // 5. Absences
  const absenceRows = SEED_ABSENCES.map((a) => {
    const personId = personIdByName.get(a.personName);
    if (!personId) throw new Error(`Unknown person in seed absences: ${a.personName}`);
    return {
      personId,
      startDate: a.startDate,
      endDate: a.endDate,
      status: a.status,
      note: a.note ?? null,
    };
  });
  if (absenceRows.length > 0) {
    await db.insert(absences).values(absenceRows);
  }

  // 6. Weekly Tuesday deploy slots: a 4-week rolling rotation across 5 teams. Every week uses up
  // the turn and carries a lead, shipping to prod or not — dev/test deploys go out every week
  // (operator, 2026-11-30; I10 in §6 of docs/planning/archive/2026-12-01-work-planner-design.md).
  const rotatingTeamNames = SEED_TEAMS.filter((t) => t.participatesInDeployRotation)
    .sort((a, b) => (a.rotationOrder ?? 0) - (b.rotationOrder ?? 0))
    .map((t) => t.name);

  const tuesdays = generateTuesdays('2026-01-06', '2027-06-29');
  let weekCounter = 0;

  const slotRows = tuesdays.map((date) => {
    let status: DeployStatus = 'deploy';
    let comment: string | null = null;

    if (date === '2026-01-06') {
      status = 'no_deploy';
      comment = 'Epiphany public holiday';
    } else if (date >= '2026-07-06' && date <= '2026-07-28') {
      status = date === '2026-07-07' ? 'bugfix_only' : 'freeze';
      comment = date === '2026-07-07' ? 'Bugfix only (summer wind-down)' : 'Vacation pause';
    } else if (date >= '2026-12-22' && date <= '2027-01-05') {
      status = 'freeze';
      comment = 'X-Mas break';
    }

    const teamIndex = Math.floor(weekCounter / 4) % rotatingTeamNames.length;
    const teamName = rotatingTeamNames[teamIndex]!;
    const leadTeamId = teamIdByName.get(teamName) ?? null;

    let leadPersonId: string | null = null;
    if (leadTeamId) {
      // Plant specific collision cases around Dec 2026:
      // - 2026-12-01: normal lead assigned, collides with EBP release
      // - 2026-12-08: Platform lead Oskar Nyström is on confirmed vacation + Innovation week
      // - 2026-12-15: intentionally unassigned Deploy Lead within 28-day horizon
      if (date === '2026-12-08') {
        const platTeamId = teamIdByName.get('Platform') ?? leadTeamId;
        leadPersonId = personIdByName.get('Oskar Nyström') ?? null;
        weekCounter++;
        return {
          workspaceId,
          deployDate: date,
          status,
          leadTeamId: platTeamId,
          leadPersonId,
          comment: 'Innovation week overlap (seeded collision)',
        };
      }
      if (date === '2026-12-15') {
        weekCounter++;
        return {
          workspaceId,
          deployDate: date,
          status,
          leadTeamId,
          leadPersonId: null,
          comment: 'Lead TBD before Christmas freeze',
        };
      }
      const defaultLeadName = DEFAULT_LEAD_BY_TEAM[teamName];
      leadPersonId = defaultLeadName ? (personIdByName.get(defaultLeadName) ?? null) : null;
      weekCounter++;
    }

    return {
      workspaceId,
      deployDate: date,
      status,
      leadTeamId,
      leadPersonId,
      comment,
    };
  });

  if (slotRows.length > 0) {
    await db.insert(deploySlots).values(slotRows);
  }

  // 7. Planning items (Annual Wheel Target Content, releases, events, demos, ceremonies)
  await db.insert(planningItems).values(
    SEED_PLANNING_ITEMS.map((item) => ({
      workspaceId,
      stream: item.stream,
      processArea: item.processArea,
      title: item.title,
      startDate: item.startDate,
      endDate: item.endDate,
      reminderDate: item.reminderDate ?? null,
      deadlineDate: item.deadlineDate ?? null,
      isTentative: item.isTentative ?? false,
      ownerRole: item.ownerRole ?? null,
      recurrenceRule: item.recurrenceRule ?? null,
      notes: item.notes ?? null,
    })),
  );
}

export async function ensureCanonicalWorkspace(db: AppDatabase): Promise<string> {
  const existing = await db
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(eq(workspaces.isCanonical, true))
    .limit(1);

  if (existing[0]) {
    return existing[0].id;
  }

  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${WORKSPACE_SYNC_LOCK_ID})`);
    // Re-check inside transaction in case of concurrent startup
    const recheck = await tx
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(eq(workspaces.isCanonical, true))
      .limit(1);
    if (recheck[0]) return recheck[0].id;

    const [created] = await tx
      .insert(workspaces)
      .values({
        slug: CANONICAL_WORKSPACE_SLUG,
        name: CANONICAL_WORKSPACE_NAME,
        isCanonical: true,
        expiresAt: null,
      })
      .returning({ id: workspaces.id });

    if (!created) throw new Error('Failed to create canonical workspace');
    await populateWorkspace(tx, created.id);
    return created.id;
  });
}

export async function resetCanonicalWorkspace(db: AppDatabase): Promise<string> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${WORKSPACE_SYNC_LOCK_ID})`);
    await tx.delete(workspaces).where(eq(workspaces.isCanonical, true));
    const [created] = await tx
      .insert(workspaces)
      .values({
        slug: CANONICAL_WORKSPACE_SLUG,
        name: CANONICAL_WORKSPACE_NAME,
        isCanonical: true,
        expiresAt: null,
      })
      .returning({ id: workspaces.id });

    if (!created) throw new Error('Failed to recreate canonical workspace');
    await populateWorkspace(tx, created.id);
    return created.id;
  });
}
