import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { readConfig } from './config.js';
import { downloadResult } from './download.js';
import { MISSING_KEY_MESSAGE, ToolError, createRedactor, type ErrorInfo } from './errors.js';
import { Api, describeError, type FetchFn } from './http.js';
import {
  convertToMidiInput,
  downloadResultInput,
  getAccountInput,
  getJobInput,
  listJobsInput,
  separateStemsInput,
} from './schemas.js';
import { type Clock, getAccount, getJob, listJobs, uploadAndStartJob } from './tools.js';

export const VERSION = '0.1.0';

export interface ServerDeps {
  env: Record<string, string | undefined>;
  fetch: FetchFn;
  clock: Clock;
  /** Log line, written to stderr by default. */
  log: (line: string) => void;
}

const systemClock: Clock = {
  now: () => Date.now(),
  sleep: (ms, signal) =>
    new Promise<void>((resolve, reject) => {
      if (signal?.aborted) {
        reject(signal.reason);
        return;
      }
      const onAbort = () => {
        clearTimeout(timer);
        reject(signal?.reason);
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      signal?.addEventListener('abort', onAbort, { once: true });
    }),
};

export function createServer(overrides: Partial<ServerDeps> = {}): McpServer {
  const deps: ServerDeps = {
    env: process.env,
    fetch: (input, init) => fetch(input, init),
    clock: systemClock,
    log: (line) => {
      process.stderr.write(`${line}\n`);
    },
    ...overrides,
  };
  const config = readConfig(deps.env);
  const redact = createRedactor(config.apiKey);
  const server = new McpServer({ name: 'musictomidi', version: VERSION });

  /** Runs a tool: key check, then the work; every answer and every log line goes through redact. */
  async function run(tool: string, signal: AbortSignal, work: (api: Api) => Promise<unknown>): Promise<CallToolResult> {
    try {
      if (!config.apiKey) throw new ToolError({ message: MISSING_KEY_MESSAGE });
      const api = new Api({ apiUrl: config.apiUrl, apiKey: config.apiKey, fetch: deps.fetch, signal });
      const result = await work(api);
      return { content: [{ type: 'text', text: redact(JSON.stringify(result, null, 2)) }] };
    } catch (error) {
      const info: ErrorInfo = error instanceof ToolError ? error.info : { message: describeError(error) };
      deps.log(redact(`${tool}: ${info.message}`));
      return { isError: true, content: [{ type: 'text', text: redact(JSON.stringify({ error: info }, null, 2)) }] };
    }
  }

  server.registerTool(
    'musictomidi_convert_to_midi',
    {
      description:
        'Uploads a local audio file to MusicToMIDI and starts a MIDI conversion job. Returns the jobId and status at once, without waiting for the job to finish.',
      inputSchema: convertToMidiInput,
    },
    ({ file_path, model, 'Idempotency-Key': idempotencyKey, ...parameters }, extra) =>
      run('musictomidi_convert_to_midi', extra.signal, (api) =>
        uploadAndStartJob(api, file_path, { operation: 'midi', model, ...parameters }, idempotencyKey),
      ),
  );

  server.registerTool(
    'musictomidi_separate_stems',
    {
      description:
        'Uploads a local audio file to MusicToMIDI and starts a stem separation job. Returns the jobId and status at once, without waiting for the job to finish.',
      inputSchema: separateStemsInput,
    },
    ({ file_path, model, 'Idempotency-Key': idempotencyKey, ...parameters }, extra) =>
      run('musictomidi_separate_stems', extra.signal, (api) =>
        uploadAndStartJob(api, file_path, { operation: 'separation', model, ...parameters }, idempotencyKey),
      ),
  );

  server.registerTool(
    'musictomidi_get_job',
    {
      description:
        'Gets a MusicToMIDI job: status, progress, stage, cost and the results when available. With wait_seconds, polls every 3 seconds until the job is done, failed or expired, or until wait_seconds have passed.',
      inputSchema: getJobInput,
    },
    ({ job_id, wait_seconds }, extra) =>
      run('musictomidi_get_job', extra.signal, (api) => getJob(api, deps.clock, job_id, wait_seconds, extra.signal)),
  );

  server.registerTool(
    'musictomidi_download_result',
    {
      description:
        'Downloads the result files of a done MusicToMIDI job into a local folder and returns the paths written. Never overwrites an existing file: a numeric suffix is added.',
      inputSchema: downloadResultInput,
    },
    ({ job_id, output_dir }, extra) =>
      run('musictomidi_download_result', extra.signal, (api) => downloadResult(api, deps.fetch, job_id, output_dir, extra.signal)),
  );

  server.registerTool(
    'musictomidi_list_jobs',
    {
      description: 'Lists the jobs of the MusicToMIDI account, newest first, one page at a time with offset and limit.',
      inputSchema: listJobsInput,
    },
    ({ offset, limit }, extra) => run('musictomidi_list_jobs', extra.signal, (api) => listJobs(api, { offset, limit })),
  );

  server.registerTool(
    'musictomidi_get_account',
    {
      description: 'Returns the credits and quotas of the MusicToMIDI account.',
      inputSchema: getAccountInput,
    },
    (_arguments, extra) => run('musictomidi_get_account', extra.signal, (api) => getAccount(api)),
  );

  return server;
}
