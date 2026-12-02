import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createServer, type ServerDeps } from '../src/server.js';
import type { Clock } from '../src/tools.js';

export const API = 'https://api.musictomidi.com/v1';
export const KEY = 'mtm_test_0123456789abcdef_SECRET';

/** Root of the package (tests run from build-test/test). */
export const PACKAGE_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

export interface Reply {
  status: number;
  json?: unknown;
  text?: string;
  headers?: Record<string, string>;
}

export type Route = Reply | Error | Array<Reply | Error>;

export interface Call {
  method: string;
  url: string;
  /** Header names in lower case. */
  headers: Record<string, string>;
  body?: Buffer;
  redirect?: string;
}

/**
 * Simulated fetch: routes are "METHOD URL"; the replies of a route are used in order,
 * the last one again and again. A request with no route throws.
 */
export function mockFetch(routes: Record<string, Route>) {
  const queues = new Map<string, Array<Reply | Error>>();
  for (const [route, replies] of Object.entries(routes)) {
    queues.set(route, Array.isArray(replies) ? [...replies] : [replies]);
  }
  const calls: Call[] = [];
  const fetch = async (input: string | URL, init: RequestInit = {}): Promise<Response> => {
    const method = (init.method ?? 'GET').toUpperCase();
    const url = String(input);
    const headers = Object.fromEntries(new Headers(init.headers).entries());
    const body = init.body == null ? undefined : Buffer.from(await new Response(init.body).arrayBuffer());
    calls.push({ method, url, headers, body, redirect: init.redirect });
    const queue = queues.get(`${method} ${url}`);
    if (!queue || queue.length === 0) throw new Error(`No simulated answer for ${method} ${url}`);
    const reply = queue.length > 1 ? queue.shift()! : queue[0]!;
    if (reply instanceof Error) throw reply;
    const text = reply.text ?? (reply.json === undefined ? '' : JSON.stringify(reply.json));
    const contentType: Record<string, string> = reply.json === undefined ? {} : { 'content-type': 'application/json' };
    return new Response(text, { status: reply.status, headers: reply.headers ?? contentType });
  };
  return {
    fetch,
    calls,
    routes: () => calls.map((call) => `${call.method} ${call.url}`),
    json: (index: number) => JSON.parse(calls[index].body!.toString('utf8')),
  };
}

export function fakeClock(): Clock & { sleeps: number[] } {
  let now = 1_000_000;
  const sleeps: number[] = [];
  return {
    now: () => now,
    sleep: async (ms) => {
      sleeps.push(ms);
      now += ms;
    },
    sleeps,
  };
}

/** MCP client connected in memory to a server built with the given dependencies. */
export async function connect(overrides: Partial<ServerDeps> = {}) {
  const logs: string[] = [];
  const server = createServer({
    env: { MUSICTOMIDI_API_KEY: KEY },
    clock: fakeClock(),
    log: (line) => logs.push(line),
    ...overrides,
  });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '0.0.0' });
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  async function call(name: string, args: Record<string, unknown> = {}) {
    const result = await client.callTool({ name, arguments: args });
    const content = result.content as Array<{ type: string; text?: string }>;
    const text = content.map((part) => part.text ?? '').join('\n');
    let json: any;
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
    return { isError: result.isError === true, text, json };
  }
  return {
    client,
    call,
    logs,
    close: async () => {
      await client.close();
      await server.close();
    },
  };
}

/** Temporary folder inside the package (build-test/tmp), removed by the test. */
export async function makeTempDir(): Promise<string> {
  const base = join(PACKAGE_ROOT, 'build-test', 'tmp');
  await mkdir(base, { recursive: true });
  return mkdtemp(join(base, 'case-'));
}

export async function removeDir(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true });
}

export async function writeAudio(dir: string, name = 'song.wav', bytes = Buffer.from('RIFF....WAVEfmt sample')) {
  const path = join(dir, name);
  await writeFile(path, bytes);
  return path;
}

export const FILE_CREATED = {
  name: 'song.wav',
  contentType: 'application/octet-stream',
  fileKey: 'uploads/vps-1a2b/song.wav',
  uploadUrl: 'https://bucket.example.com/uploads/song.wav?X-Signature=abc',
  headers: { 'Content-Type': 'application/octet-stream' },
  expiresAt: '2026-11-07T13:30:00Z',
  retentionHours: 24,
  next: { method: 'PUT', description: 'Send the audio bytes to uploadUrl with headers.' },
};

export const JOB_VALIDATING = {
  jobId: 'e3f4c5',
  status: 'validating',
  operation: 'midi',
  model: 'v2',
  queuedAt: '2026-11-07T12:00:00Z',
  credits: 30,
  retentionHours: 24,
  poll: { method: 'GET', url: '/v1/jobs/e3f4c5' },
};

/** POST /v1/files, PUT to uploadUrl, POST /v1/jobs, all successful. */
export function startRoutes(job: unknown = JOB_VALIDATING): Record<string, Route> {
  return {
    [`POST ${API}/files`]: { status: 201, json: FILE_CREATED },
    [`PUT ${FILE_CREATED.uploadUrl}`]: { status: 200, text: '' },
    [`POST ${API}/jobs`]: { status: 202, json: job },
  };
}
