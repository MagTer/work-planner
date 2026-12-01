import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import {
  workspaceSnapshotSchema,
  XLSX_CONTENT_TYPE,
  type BootstrapYearPlan,
  type BootstrapYearRequest,
  type DailyCapacity,
  type DeploySlot,
  type Evaluation,
  type ImportReport,
  type LeadCandidate,
  type RotationAssignment,
  type SessionInfo,
  type WeeklyCapacity,
  type WorkspaceSnapshot,
} from '../shared/index.js';
import { t } from './i18n/index.js';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
  ) {
    super(message);
  }
}

/**
 * An error as the user reads it, through the catalogue. A server refusal keeps the server's own
 * message (API data, English like every log and error message of the repository) with its
 * status; a failed fetch says the server could not be reached instead of "TypeError: Failed to
 * fetch".
 */
export function describeError(err: unknown): string {
  if (err instanceof ApiError) return t('app.error.http', { detail: err.message, status: String(err.status) });
  if (err instanceof TypeError) return t('app.error.network');
  return t('app.error.unexpected', { detail: err instanceof Error ? err.message : String(err) });
}

async function parseResponse<T>(response: Response): Promise<{ data: T; forked: boolean }> {
  const forked = response.headers.get('x-sandbox-forked') === 'true';
  if (response.status === 204) return { data: undefined as T, forked };
  const text = await response.text();
  let parsed: unknown = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    // Not JSON: reported below with the status, never swallowed.
  }
  if (!response.ok) {
    const message =
      parsed && typeof parsed === 'object' && 'error' in parsed && typeof parsed.error === 'string'
        ? parsed.error
        : `${response.status} ${response.statusText}`;
    const code =
      parsed && typeof parsed === 'object' && 'code' in parsed && typeof parsed.code === 'string'
        ? parsed.code
        : undefined;
    throw new ApiError(response.status, message, code);
  }
  return { data: parsed as T, forked };
}

async function request<T>(method: string, url: string, body?: unknown): Promise<{ data: T; forked: boolean }> {
  const response = await fetch(url, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: 'same-origin',
  });
  return parseResponse<T>(response);
}

async function requestBinary<T>(
  url: string,
  contentType: string,
  body: ArrayBuffer,
): Promise<{ data: T; forked: boolean }> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': contentType },
    body,
    credentials: 'same-origin',
  });
  return parseResponse<T>(response);
}

export async function fetchWorkspace(): Promise<WorkspaceSnapshot> {
  // Parsed, so a drift between server and client contract fails here, loudly.
  return workspaceSnapshotSchema.parse((await request<unknown>('GET', '/api/workspace')).data);
}

export interface CapacityResponse {
  from: string;
  to: string;
  operationsCalendarCode: string;
  operationsCalendarFound: boolean;
  days: DailyCapacity[];
}

export async function fetchCapacity(from: string, to: string): Promise<CapacityResponse> {
  const q = new URLSearchParams({ from, to, granularity: 'day' });
  return (await request<CapacityResponse>('GET', `/api/capacity?${q}`)).data;
}

export interface WeeklyCapacityResponse {
  from: string;
  to: string;
  operationsCalendarCode: string;
  operationsCalendarFound: boolean;
  weeks: WeeklyCapacity[];
}

export async function fetchWeeklyCapacity(from: string, to: string): Promise<WeeklyCapacityResponse> {
  const q = new URLSearchParams({ from, to, granularity: 'week' });
  return (await request<WeeklyCapacityResponse>('GET', `/api/capacity?${q}`)).data;
}

export async function previewYearBootstrap(body: BootstrapYearRequest): Promise<BootstrapYearPlan> {
  return (await request<BootstrapYearPlan>('POST', '/api/planning-items/bootstrap/preview', body)).data;
}

export async function fetchFindings(from: string, to: string, today: string): Promise<Evaluation> {
  const q = new URLSearchParams({ from, to, today });
  return (await request<Evaluation>('GET', `/api/findings?${q}`)).data;
}

export async function fetchLeadCandidates(slotId: string): Promise<{ slot: DeploySlot; candidates: LeadCandidate[] }> {
  return (await request<{ slot: DeploySlot; candidates: LeadCandidate[] }>('GET', `/api/deploy-slots/${slotId}/lead-candidates`)).data;
}

export async function previewRotation(body: {
  anchorSlotId: string;
  teamId: string;
  position: number;
  deploysPerTeam: number;
}): Promise<RotationAssignment[]> {
  return (await request<{ assignments: RotationAssignment[] }>('POST', '/api/deploy-slots/rotation/preview', body)).data
    .assignments;
}

export interface ImportReplacesCounts {
  people: number;
  teams: number;
  holidayEntries: number;
  absences: number;
  deploySlots: number;
  planningItems: number;
}

export interface ImportPreviewResponse {
  mode: 'preview';
  report: ImportReport;
  replaces: ImportReplacesCounts;
}

export interface ImportCommitResponse {
  mode: 'commit';
  report: ImportReport;
}

export function buildImportUrl(options: {
  mode: 'preview' | 'commit';
  anonymize: boolean;
  targetYear?: number;
}): string {
  const q = new URLSearchParams({
    mode: options.mode,
    anonymize: options.anonymize ? 'true' : 'false',
  });
  if (options.targetYear !== undefined) {
    q.set('targetYear', String(options.targetYear));
  }
  return `/api/import/xlsx?${q}`;
}

export async function previewXlsxImport(
  bytes: ArrayBuffer,
  options: { anonymize: boolean; targetYear?: number },
): Promise<ImportPreviewResponse> {
  const url = buildImportUrl({ mode: 'preview', ...options });
  return (await requestBinary<ImportPreviewResponse>(url, XLSX_CONTENT_TYPE, bytes)).data;
}

export async function loginAdmin(password: string): Promise<SessionInfo> {
  return (await request<SessionInfo>('POST', '/api/admin/login', { password })).data;
}

export interface WriteRequest {
  method: 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  url: string;
  body?: unknown;
  /** True when the response replaces record ids (sandbox reset, canonical reset, workbook import). */
  replacesIds?: boolean;
}

export interface BinaryWriteRequest {
  url: string;
  contentType: string;
  body: ArrayBuffer;
  replacesIds?: boolean;
}

type MutationInput =
  | { kind: 'json'; req: WriteRequest }
  | { kind: 'binary'; req: BinaryWriteRequest };

/**
 * One write at a time, then every query refetched before the next may start. A visitor's first
 * write forks a sandbox and every record gets a new id (src/server/sandbox.ts); a second write
 * built from the old snapshot would name ids the sandbox does not have. So the UI refuses a new
 * write while one is in flight (`busy`) instead of queueing it.
 */
export function useWrite() {
  const queryClient = useQueryClient();
  const [forkedNotice, setForkedNotice] = useState(false);
  // A write refused because another is in flight is said out loud, never dropped silently
  // (PR #8 review): the user repeats it once the save is done.
  const [refusedNotice, setRefusedNotice] = useState(false);
  // A ref, not mutation.isPending: two writes fired in the same tick both read the last render's
  // isPending as false (PR #8 review).
  const inFlight = useRef(false);
  const mutation = useMutation({
    mutationFn: async (input: MutationInput) => {
      const result =
        input.kind === 'json'
          ? await request<unknown>(input.req.method, input.req.url, input.req.body)
          : await requestBinary<unknown>(input.req.url, input.req.contentType, input.req.body);
      if (result.forked) {
        setForkedNotice(true);
      }
      if (result.forked || input.req.replacesIds) {
        // The snapshot first, so views keyed by a record id move to the new ids before
        // anything refetches; refetching everything at once asked for lead-candidates of the old
        // slot id and got a 404 (measured in the browser, PR #8).
        await queryClient.refetchQueries({ queryKey: ['workspace'] });
        // Dropped, not refetched: until the panel re-renders, its query still names the old id.
        queryClient.removeQueries({ queryKey: ['lead-candidates'] });
        await queryClient.invalidateQueries({ predicate: (q) => q.queryKey[0] !== 'lead-candidates' });
        return result.data;
      }
      await queryClient.invalidateQueries();
      return result.data;
    },
  });

  const run = (input: MutationInput) => {
    if (inFlight.current) {
      setRefusedNotice(true);
      return Promise.reject(new ApiError(0, 'busy'));
    }
    inFlight.current = true;
    setRefusedNotice(false);
    return mutation.mutateAsync(input).finally(() => {
      inFlight.current = false;
    });
  };

  return {
    write: (req: WriteRequest) => run({ kind: 'json', req }),
    writeBinary: (req: BinaryWriteRequest) => run({ kind: 'binary', req }),
    refreshAll: async () => {
      await queryClient.refetchQueries({ queryKey: ['workspace'] });
      queryClient.removeQueries({ queryKey: ['lead-candidates'] });
      await queryClient.invalidateQueries({ predicate: (q) => q.queryKey[0] !== 'lead-candidates' });
    },
    busy: mutation.isPending,
    error: mutation.error,
    clearError: mutation.reset,
    forkedNotice,
    dismissForkedNotice: () => setForkedNotice(false),
    refusedNotice,
    dismissRefusedNotice: () => setRefusedNotice(false),
  };
}

export type Writer = ReturnType<typeof useWrite>;
