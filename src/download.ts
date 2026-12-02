import { mkdir, open, unlink } from 'node:fs/promises';
import { extname, isAbsolute, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import { type ErrorInfo, ToolError, isObject, jobErrorInfo, truncateBody } from './errors.js';
import { type Api, type FetchFn, type Json, describeError, returnedUrl } from './http.js';
import { fetchJob } from './tools.js';

export interface Target {
  /** Field of results the URL comes from, e.g. midiUrl or stems[0].mp3Url. */
  field: string;
  url: string;
  fileName: string;
}

/** Characters not allowed in a file name are replaced by _. */
export function safeFileName(name: string): string {
  return name.replace(/[\x00-\x1f\x7f<>:"/\\|?*]/g, '_');
}

function urlExtension(raw: string): string {
  try {
    return extname(new URL(raw).pathname);
  } catch {
    return '';
  }
}

/**
 * Names of the /developers examples: <name>.mid, <name>.raw.mid, <name>.original.<extension of audioName>,
 * <stem>.flac and <stem>.mp3; stemUrl: <name>.stem.<extension of its URL>.
 */
export function resultTargets(results: Json): { targets: Target[]; errors: Array<ErrorInfo & { field: string }> } {
  const targets: Target[] = [];
  const errors: Array<ErrorInfo & { field: string }> = [];
  const name = typeof results.name === 'string' && results.name !== '' ? results.name : undefined;
  const named: Array<[string, (base: string) => string]> = [
    ['midiUrl', (base) => `${base}.mid`],
    ['rawMidiUrl', (base) => `${base}.raw.mid`],
    ['stemUrl', (base) => `${base}.stem${urlExtension(String(results.stemUrl))}`],
    [
      'audioUrl',
      (base) => `${base}.original${typeof results.audioName === 'string' ? extname(results.audioName) : ''}`,
    ],
  ];
  for (const [field, fileName] of named) {
    const url = results[field];
    if (typeof url !== 'string') continue;
    if (!name) {
      errors.push({ field, message: `results.name is missing: no file name for ${field}.` });
      continue;
    }
    targets.push({ field, url, fileName: safeFileName(fileName(name)) });
  }
  if (Array.isArray(results.stems)) {
    results.stems.forEach((stem: unknown, index) => {
      if (!isObject(stem)) return;
      for (const [key, extension] of [
        ['url', '.flac'],
        ['mp3Url', '.mp3'],
      ] as const) {
        const url = stem[key];
        if (typeof url !== 'string') continue;
        const field = `stems[${index}].${key}`;
        if (typeof stem.name !== 'string' || stem.name === '') {
          errors.push({ field, message: `stems[${index}].name is missing: no file name for ${field}.` });
          continue;
        }
        targets.push({ field, url, fileName: safeFileName(`${stem.name}${extension}`) });
      }
    });
  }
  return { targets, errors };
}

/** Name with " (n)" before the extension: song.mid, song (1).mid, song (2).mid… */
export function numbered(fileName: string, n: number): string {
  if (n === 0) return fileName;
  const dot = fileName.indexOf('.', 1);
  return dot === -1 ? `${fileName} (${n})` : `${fileName.slice(0, dot)} (${n})${fileName.slice(dot)}`;
}

/** Writes the body in a new file of dir; never overwrites: adds " (n)" when the name is taken. */
async function writeNewFile(dir: string, fileName: string, body: ReadableStream<Uint8Array>): Promise<string> {
  for (let n = 0; ; n += 1) {
    const path = join(dir, numbered(fileName, n));
    let handle;
    try {
      handle = await open(path, 'wx');
    } catch (error) {
      if ((error as { code?: string }).code === 'EEXIST') continue;
      throw error;
    }
    try {
      await pipeline(Readable.fromWeb(body as WebReadableStream<Uint8Array>), handle.createWriteStream());
    } catch (error) {
      await handle.close().catch(() => undefined);
      await unlink(path).catch(() => undefined);
      throw error;
    }
    return path;
  }
}

/** GET of a URL returned by the API, without the key and without following redirects. */
async function downloadOne(fetchFn: FetchFn, target: Target, dir: string, signal?: AbortSignal): Promise<string> {
  const url = returnedUrl(target.url, 'download');
  const label = `GET ${url.origin}`;
  let response: Response;
  try {
    response = await fetchFn(url, { method: 'GET', redirect: 'manual', signal });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new ToolError({ message: `Network error on ${label}: ${describeError(error)}` });
  }
  if (!response.ok || !response.body) {
    const text = await response.text().catch(() => '');
    throw new ToolError({ message: `Unexpected HTTP response to ${label}.`, httpStatus: response.status, body: truncateBody(text) });
  }
  try {
    return await writeNewFile(dir, target.fileName, response.body);
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new ToolError({ message: `Could not write ${target.fileName}: ${describeError(error)}` });
  }
}

/** Downloads every result file of a done job into outputDir, created if missing. */
export async function downloadResult(
  api: Api,
  fetchFn: FetchFn,
  jobId: string,
  outputDir: string,
  signal?: AbortSignal,
): Promise<Json> {
  if (!isAbsolute(outputDir)) throw new ToolError({ message: `output_dir must be an absolute path: ${outputDir}` });
  const job = await fetchJob(api, jobId);
  if (job.status !== 'done') {
    const error = jobErrorInfo(job);
    throw new ToolError({
      message: `The job is not done (status: ${job.status}).${error ? ` ${error.message}` : ''}`,
      ...(error?.code ? { code: error.code } : {}),
    });
  }
  const results = isObject(job.results) ? job.results : {};
  const { targets, errors } = resultTargets(results);
  try {
    await mkdir(outputDir, { recursive: true });
  } catch (error) {
    throw new ToolError({ message: `Could not create output_dir ${outputDir}: ${describeError(error)}` });
  }
  const written: string[] = [];
  const failures: Array<ErrorInfo & { field: string }> = [...errors];
  for (const target of targets) {
    try {
      written.push(await downloadOne(fetchFn, target, outputDir, signal));
    } catch (error) {
      if (signal?.aborted) throw error;
      const info: ErrorInfo = error instanceof ToolError ? error.info : { message: describeError(error) };
      failures.push({ field: target.field, ...info });
    }
  }
  return failures.length > 0 ? { written, errors: failures } : { written };
}
