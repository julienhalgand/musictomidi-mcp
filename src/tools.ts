import { basename } from 'node:path';
import { ToolError, isObject, jobErrorInfo } from './errors.js';
import { checkInputFile, fileBody } from './files.js';
import { type Api, type ApiResponse, type Json, unexpectedResponse } from './http.js';

export const POLL_INTERVAL_MS = 3000;

/** Terminal states of GET /v1/jobs/{jobId} (answer 200): done, failed, expired. */
export const FINAL_STATUSES: ReadonlySet<string> = new Set(['done', 'failed', 'expired']);

export interface Clock {
  now(): number;
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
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

/**
 * POST /v1/files, PUT of the file to uploadUrl with the headers received, then POST /v1/jobs.
 * Returns at once with jobId and status.
 */
export async function uploadAndStartJob(
  api: Api,
  filePath: string,
  job: Json,
  idempotencyKey?: string,
): Promise<{ jobId: string; status: string; fileKey: string }> {
  await checkInputFile(filePath);
  const file = await api.request('POST', '/files', { body: { name: basename(filePath) } });
  const { fileKey, uploadUrl, headers } = file.data;
  if (typeof fileKey !== 'string' || typeof uploadUrl !== 'string' || !isObject(headers)) {
    throw unexpectedResponse(file.label, file.httpStatus, file.text);
  }
  await api.upload(uploadUrl, stringHeaders(headers), await fileBody(filePath));
  const jobHeaders = idempotencyKey === undefined ? undefined : { 'Idempotency-Key': idempotencyKey };
  const created = requireJob(await api.request('POST', '/jobs', { body: { fileKey, ...job }, headers: jobHeaders }));
  return { jobId: created.jobId, status: created.status, fileKey };
}

function jobPath(jobId: string): string {
  if (jobId === '.' || jobId === '..') throw new ToolError({ message: `Invalid job_id: ${jobId}` });
  return `/jobs/${encodeURIComponent(jobId)}`;
}

export async function fetchJob(api: Api, jobId: string): Promise<Json & { jobId: string; status: string }> {
  return requireJob(await api.request('GET', jobPath(jobId)));
}

/** Status, progress, stage, cost and results as the API sends them, and the error of a failed or expired job. */
export function summarizeJob(job: Json): Json {
  const summary: Json = {};
  for (const field of ['status', 'progress', 'stage', 'cost', 'results']) {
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
