import { DEVELOPERS_URL, SITE_URL } from './config.js';

/** What a tool returns when it fails. */
export interface ErrorInfo {
  /** Clear English message. */
  message: string;
  /** error.code sent by the API, unchanged. */
  code?: string;
  /** HTTP status of the response. */
  httpStatus?: number;
  /** error.message sent by the API, unchanged. */
  apiMessage?: string;
  /** error.details sent by the API, unchanged. */
  details?: unknown;
  /** Body of an unexpected HTTP response, cut to 500 characters. */
  body?: string;
}

export class ToolError extends Error {
  readonly info: ErrorInfo;

  constructor(info: ErrorInfo) {
    super(info.message);
    this.name = 'ToolError';
    this.info = info;
  }
}

export const BODY_LIMIT = 500;

export function truncateBody(text: string): string {
  const characters = Array.from(text);
  return characters.length <= BODY_LIMIT ? text : characters.slice(0, BODY_LIMIT).join('');
}

export const MISSING_KEY_MESSAGE =
  `MUSICTOMIDI_API_KEY is not set. Create an API key on ${DEVELOPERS_URL} ` +
  'and set it in the MUSICTOMIDI_API_KEY environment variable.';

/** Where an error.code was read: an HTTP error response, or a failed or expired job. */
export type ErrorSource = 'response' | 'job';

/**
 * One message per error.code: the codes of the OpenAPI (Error, JobFailed, JobExpired,
 * 413 file_too_large, 400 option_not_supported) and of the error table of /developers.
 * insufficient_credits is built by insufficientCreditsMessage.
 */
const MESSAGES: Record<string, string | ((source: ErrorSource) => string)> = {
  missing_api_key: `No API key was sent. Set MUSICTOMIDI_API_KEY to a key created on ${DEVELOPERS_URL}.`,
  invalid_api_key: `The API key is unknown. Check MUSICTOMIDI_API_KEY or create a key on ${DEVELOPERS_URL}.`,
  revoked_api_key: `The API key has been revoked. Create a new key on ${DEVELOPERS_URL}.`,
  rate_limited: 'Too many requests: the limit is 60 requests per minute per key. Retry later.',
  unknown_model: 'Unknown model.',
  option_not_supported: 'An option is not supported by this model.',
  option_out_of_range: 'An option value is out of range.',
  invalid_request: (source) =>
    source === 'job' ? 'The selection is outside the audio file.' : 'The request is invalid.',
  file_not_found: 'The uploaded file is unknown for this account.',
  file_forbidden: 'The uploaded file belongs to another account.',
  file_expired: 'The uploaded file has expired: uploaded files are kept 24 hours.',
  file_too_large: 'The file is larger than 4 GB.',
  input_file_error: 'The file is unreadable or has no audio.',
  audio_too_long: 'The audio is longer than 2 hours (7200 s).',
  job_failed: 'The job failed.',
  internal_error: 'The job was interrupted by a server failure. Submit it again.',
  upstream_error: 'The conversion or storage service is temporarily unavailable.',
  storage_unavailable: 'The conversion or storage service is temporarily unavailable.',
  idempotency_conflict:
    'This Idempotency-Key was already used with a different request (other parameters, another file, or the same file sent again after a restart of this server), so no job was started. Find the job already started with musictomidi_list_jobs, or use another Idempotency-Key.',
  idempotency_in_progress:
    'The first request with this Idempotency-Key is still starting the job. Call again in a few seconds.',
  job_not_found: 'The job is unknown for this account.',
  result_expired: 'The results have expired: results are only kept 24 hours.',
  paused: 'An update of the service is in progress.',
};

export interface CreditFigures {
  /** Cost of the job, in credits. */
  cost?: number;
  /** Balance of the account, in credits. */
  credits?: number;
}

function inCredits(amount: number): string {
  return `${amount} credit${amount === 1 ? '' : 's'}`;
}

export function insufficientCreditsMessage({ cost, credits }: CreditFigures): string {
  const figures: string[] = [];
  if (cost !== undefined) figures.push(`the job costs ${inCredits(cost)}`);
  if (credits !== undefined) figures.push(`the balance is ${inCredits(credits)}`);
  const between = figures.length > 0 ? ` (${figures.join(', ')})` : '';
  return `Not enough credits for this job${between}. Get credits on ${SITE_URL}.`;
}

export function messageForCode(code: string, source: ErrorSource, figures: CreditFigures = {}): string {
  if (code === 'insufficient_credits') return insufficientCreditsMessage(figures);
  const entry = MESSAGES[code];
  if (typeof entry === 'function') return entry(source);
  if (typeof entry === 'string') return entry;
  return `The MusicToMIDI API returned the error code "${code}".`;
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** Error of an HTTP error response that carries error.code (schema Error). */
export function apiErrorInfo(httpStatus: number, error: Record<string, unknown>): ErrorInfo {
  const code = String(error.code);
  const details = isObject(error.details) ? error.details : undefined;
  const info: ErrorInfo = {
    message: messageForCode(code, 'response', {
      cost: finiteNumber(details?.cost),
      credits: finiteNumber(details?.credits),
    }),
    code,
    httpStatus,
  };
  if (typeof error.message === 'string') info.apiMessage = error.message;
  if (error.details !== undefined && error.details !== null) info.details = error.details;
  return info;
}

/** Error of a failed or expired job (schemas JobFailed and JobExpired). */
export function jobErrorInfo(job: Record<string, unknown>): ErrorInfo | undefined {
  const error = job.error;
  if (!isObject(error) || typeof error.code !== 'string') return undefined;
  const details = isObject(error.details) ? error.details : undefined;
  const info: ErrorInfo = {
    message: messageForCode(error.code, 'job', {
      cost: finiteNumber(details?.cost),
      credits: finiteNumber(details?.credits) ?? finiteNumber(job.credits),
    }),
    code: error.code,
  };
  if (typeof error.message === 'string') info.apiMessage = error.message;
  return info;
}

/** Removes the API key from a text: raw, as escaped in JSON, and as encoded in a URL. */
export function createRedactor(secret: string | undefined): (text: string) => string {
  if (!secret) return (text) => text;
  const forms = [...new Set([secret, JSON.stringify(secret).slice(1, -1), encodeURIComponent(secret)])];
  return (text) => forms.reduce((result, form) => result.split(form).join('[redacted]'), text);
}
