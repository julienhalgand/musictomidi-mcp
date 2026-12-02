import { basename } from 'node:path';
import { ToolError, isObject, jobErrorInfo } from './errors.js';
import { type InputFile, checkInputFile, fileBody } from './files.js';
import { type Api, type ApiResponse, type Json, unexpectedResponse } from './http.js';

export const POLL_INTERVAL_MS = 3000;

/** Terminal states of GET /v1/jobs/{jobId} (answer 200): done, failed, expired. */
export const FINAL_STATUSES: ReadonlySet<string> = new Set(['done', 'failed', 'expired']);

/** The API keeps an uploaded file 24 hours (retentionHours of POST /v1/files). */
const FILE_RETENTION_MS = 24 * 60 * 60 * 1000;

/** error.code of POST /v1/jobs when the API no longer has the file. */
const FILE_GONE: ReadonlySet<string | undefined> = new Set(['file_not_found', 'file_expired']);

export interface Clock {
  now(): number;
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
}

/** A file sent with an Idempotency-Key: its path, its size and date of last change, when it was sent, its fileKey. */
interface SentFile extends InputFile {
  filePath: string;
  sentAt: number;
  fileKey: Promise<string>;
}

/**
 * Files sent with an Idempotency-Key, by key, kept in memory as long as the server runs and the API keeps them.
 * POST /v1/files gives a new fileKey each time, and the same Idempotency-Key with another fileKey is
 * refused (409 idempotency_conflict): the same call again has to reuse the fileKey of the first call.
 */
export class SentFiles {
  private readonly byKey = new Map<string, SentFile>();

  constructor(private readonly now: () => number) {}

  private kept(sent: SentFile): boolean {
    return this.now() - sent.sentAt < FILE_RETENTION_MS;
  }

  /** The file sent with this key, when it is the same unchanged file and the API still keeps it. */
  find(idempotencyKey: string, filePath: string, file: InputFile): SentFile | undefined {
    const sent = this.byKey.get(idempotencyKey);
    if (!sent || !this.kept(sent)) return undefined;
    return sent.filePath === filePath && sent.size === file.size && sent.mtimeMs === file.mtimeMs ? sent : undefined;
  }

  /** Remembers the file being sent with this key, and drops the files that the API no longer keeps. */
  remember(idempotencyKey: string, filePath: string, file: InputFile, fileKey: Promise<string>): SentFile {
    const sent: SentFile = { filePath, ...file, sentAt: this.now(), fileKey };
    // Oldest first: a key that is set again moves to the end.
    this.byKey.delete(idempotencyKey);
    for (const [key, old] of this.byKey) {
      if (this.kept(old)) break;
      this.byKey.delete(key);
    }
    this.byKey.set(idempotencyKey, sent);
    return sent;
  }

  /** Forgets the file of this key; with sent, only when it is still that one. */
  forget(idempotencyKey: string, sent?: SentFile): void {
    if (!sent || this.byKey.get(idempotencyKey) === sent) this.byKey.delete(idempotencyKey);
  }
}

function stringHeaders(headers: Record<string, unknown>): Record<string, string> {
  return Object.fromEntries(Object.entries(headers).map(([name, value]) => [name, String(value)]));
}

function requireJob(response: ApiResponse): Json & { jobId: string; status: string } {
  const { jobId, status } = response.data;
  if (typeof jobId !== 'string' || typeof status !== 'string') {
    throw unexpectedResponse(response.label, response.httpStatus, response.text);
  }
  return { ...response.data, jobId, status };
}

/** POST /v1/files, then PUT of the file to uploadUrl with the headers received. Returns the fileKey. */
async function sendFile(api: Api, filePath: string): Promise<string> {
  const file = await api.request('POST', '/files', { body: { name: basename(filePath) } });
  const { fileKey, uploadUrl, headers } = file.data;
  if (typeof fileKey !== 'string' || typeof uploadUrl !== 'string' || !isObject(headers)) {
    throw unexpectedResponse(file.label, file.httpStatus, file.text);
  }
  await api.upload(uploadUrl, stringHeaders(headers), await fileBody(filePath));
  return fileKey;
}

/** Sends the file, unless the same unchanged file was already sent with this Idempotency-Key: then its fileKey. */
async function sendFileOnce(
  api: Api,
  sentFiles: SentFiles,
  idempotencyKey: string,
  filePath: string,
  file: InputFile,
): Promise<string> {
  const sent = sentFiles.find(idempotencyKey, filePath, file);
  if (sent) {
    try {
      return await sent.fileKey;
    } catch {
      // That send failed: the file is sent again.
    }
  }
  const sending = sentFiles.remember(idempotencyKey, filePath, file, sendFile(api, filePath));
  try {
    return await sending.fileKey;
  } catch (error) {
    sentFiles.forget(idempotencyKey, sending);
    throw error;
  }
}

async function startJob(
  api: Api,
  fileKey: string,
  job: Json,
  headers?: Record<string, string>,
): Promise<{ jobId: string; status: string }> {
  const created = requireJob(await api.request('POST', '/jobs', { body: { fileKey, ...job }, headers }));
  return { jobId: created.jobId, status: created.status };
}

/**
 * POST /v1/files, PUT of the file to uploadUrl with the headers received, then POST /v1/jobs.
 * Returns at once with jobId and status. With an Idempotency-Key, the same unchanged file is
 * sent once: the same call again only repeats POST /v1/jobs, and the API returns the job already started.
 */
export async function uploadAndStartJob(
  api: Api,
  sentFiles: SentFiles,
  filePath: string,
  job: Json,
  idempotencyKey?: string,
): Promise<{ jobId: string; status: string }> {
  const file = await checkInputFile(filePath);
  if (idempotencyKey === undefined) return startJob(api, await sendFile(api, filePath), job);
  const fileKey = await sendFileOnce(api, sentFiles, idempotencyKey, filePath, file);
  try {
    return await startJob(api, fileKey, job, { 'Idempotency-Key': idempotencyKey });
  } catch (error) {
    // The API no longer has the file (kept 24 hours): the next call sends it again.
    if (error instanceof ToolError && FILE_GONE.has(error.info.code)) sentFiles.forget(idempotencyKey);
    throw error;
  }
}

function jobPath(jobId: string): string {
  if (jobId === '.' || jobId === '..') throw new ToolError({ message: `Invalid job_id: ${jobId}` });
  return `/jobs/${encodeURIComponent(jobId)}`;
}

export async function fetchJob(api: Api, jobId: string): Promise<Json & { jobId: string; status: string }> {
  return requireJob(await api.request('GET', jobPath(jobId)));
}

/** Status, progress, stage, cost, results and testMode as the API sends them, and the error of a failed or expired job. */
export function summarizeJob(job: Json): Json {
  const summary: Json = {};
  for (const field of ['status', 'progress', 'stage', 'cost', 'results', 'testMode']) {
    if (job[field] !== undefined) summary[field] = job[field];
  }
  const error = jobErrorInfo(job);
  if (error) summary.error = error;
  return summary;
}

/** GET /v1/jobs/{jobId}; with waitSeconds > 0, again every 3 s until a final status or until waitSeconds. */
export async function getJob(
  api: Api,
  clock: Clock,
  jobId: string,
  waitSeconds: number,
  signal?: AbortSignal,
): Promise<Json> {
  const deadline = clock.now() + waitSeconds * 1000;
  let job = await fetchJob(api, jobId);
  while (!FINAL_STATUSES.has(job.status) && clock.now() + POLL_INTERVAL_MS <= deadline) {
    await clock.sleep(POLL_INTERVAL_MS, signal);
    job = await fetchJob(api, jobId);
  }
  return summarizeJob(job);
}

/** GET /v1/jobs with offset and limit; returns the page as the API sends it. */
export async function listJobs(api: Api, query: { offset?: number; limit?: number }): Promise<Json> {
  return (await api.request('GET', '/jobs', { query })).data;
}

/** GET /v1/account; returns the credits and the quotas. */
export async function getAccount(api: Api): Promise<Json> {
  const { data } = await api.request('GET', '/account');
  return { credits: data.credits, quotas: data.quotas };
}

/** GET /v1/account; returns the prices as the API sends them. */
export async function getPrices(api: Api): Promise<Json> {
  const account = await api.request('GET', '/account');
  if (!Array.isArray(account.data.prices)) throw unexpectedResponse(account.label, account.httpStatus, account.text);
  return { prices: account.data.prices };
}
