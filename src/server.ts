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
  getPricesInput,
  listJobsInput,
  separateStemsInput,
} from './schemas.js';
import { type Clock, SentFiles, getAccount, getJob, getPrices, listJobs, uploadAndStartJob } from './tools.js';

export const VERSION = '0.1.3';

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

/** Last sentence of the two tools that start a job: what they return and what each value is for. */
const AFTER_START =
  'Returns at once, without waiting for the end of the job: jobId (give it to musictomidi_get_job to get the status, then to musictomidi_download_result to get the files) and status.';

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
  /** Files already sent with an Idempotency-Key, remembered as long as this server runs. */
  const sentFiles = new SentFiles(() => deps.clock.now());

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
      description: `Uploads a local audio or video file to MusicToMIDI and starts a MIDI conversion job. ${AFTER_START}`,
      inputSchema: convertToMidiInput,
    },
    ({ file_path, model, 'Idempotency-Key': idempotencyKey, ...parameters }, extra) =>
      run('musictomidi_convert_to_midi', extra.signal, (api) =>
        uploadAndStartJob(api, sentFiles, file_path, { operation: 'midi', model, ...parameters }, idempotencyKey),
      ),
  );

  server.registerTool(
    'musictomidi_separate_stems',
    {
      description: `Uploads a local audio or video file to MusicToMIDI and starts a stem separation job, whose result is one audio file per stem. ${AFTER_START}`,
      inputSchema: separateStemsInput,
    },
    ({ file_path, model, 'Idempotency-Key': idempotencyKey, ...parameters }, extra) =>
      run('musictomidi_separate_stems', extra.signal, (api) =>
        uploadAndStartJob(api, sentFiles, file_path, { operation: 'separation', model, ...parameters }, idempotencyKey),
      ),
  );

  server.registerTool(
    'musictomidi_get_job',
    {
      description:
        'Returns the state of a MusicToMIDI job, without downloading anything: status (validating, starting, running, then done, failed or expired), progress, stage, cost, the results once done (links to the result files, bpm, key, duration…), the error of a failed or expired job, and testMode true for the sample job of a test key (no conversion: always the same sample files, never the file sent). While the status is validating, starting or running, call again (wait_seconds waits inside the call); once it is done, use the links of the results, or call musictomidi_download_result to save the files in a folder.',
      inputSchema: getJobInput,
    },
    ({ job_id, wait_seconds }, extra) =>
      run('musictomidi_get_job', extra.signal, (api) => getJob(api, deps.clock, job_id, wait_seconds, extra.signal)),
  );

  server.registerTool(
    'musictomidi_download_result',
    {
      description:
        'Saves the result files of a done MusicToMIDI job in a local folder, where musictomidi_get_job only gives their links, and returns the paths written: <name>.mid (MIDI), <name>.raw.mid (MIDI before filtering and quantization), <name>.stem.<ext> (isolated voice or drums), <name>.original.<ext> (the audio sent; with a test key, a sample and not the file sent), and each stem as <stem>.flac and/or <stem>.mp3. Never overwrites an existing file: a number is added to the name, as in song (1).mid.',
      inputSchema: downloadResultInput,
    },
    ({ job_id, output_dir }, extra) =>
      run('musictomidi_download_result', extra.signal, (api) => downloadResult(api, deps.fetch, job_id, output_dir, extra.signal)),
  );

  server.registerTool(
    'musictomidi_list_jobs',
    {
      description:
        'Lists the jobs of the MusicToMIDI account, newest first, one page at a time: for each job its jobId, createdAt, model, cost, audioName and status (running, done, or refunded for a failed or expired job, which is not charged). A test key lists only its test jobs; open a listed job with musictomidi_get_job.',
      inputSchema: listJobsInput,
    },
    ({ offset, limit }, extra) => run('musictomidi_list_jobs', extra.signal, (api) => listJobs(api, { offset, limit })),
  );

  server.registerTool(
    'musictomidi_get_account',
    {
      description: 'Returns the credits and the quotas of the MusicToMIDI account. The prices are in musictomidi_get_prices.',
      inputSchema: getAccountInput,
    },
    (_arguments, extra) => run('musictomidi_get_account', extra.signal, (api) => getAccount(api)),
  );

  server.registerTool(
    'musictomidi_get_prices',
    {
      description:
        'Returns the prices of the MusicToMIDI account as GET /v1/account sends them: one entry per model, with creditsPerSegment and segmentSeconds. A job costs (floor(seconds / segmentSeconds) + 1) × creditsPerSegment credits, seconds being the duration of the audio, or of the part chosen with startSeconds and endSeconds.',
      inputSchema: getPricesInput,
    },
    (_arguments, extra) => run('musictomidi_get_prices', extra.signal, (api) => getPrices(api)),
  );

  return server;
}
