import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, describe, it } from 'node:test';
import {
  API,
  FILE_CREATED,
  JOB_VALIDATING,
  KEY,
  connect,
  fakeClock,
  makeTempDir,
  mockFetch,
  removeDir,
  startRoutes,
  writeAudio,
} from './helpers.js';

let dir: string;
before(async () => {
  dir = await makeTempDir();
});
after(async () => {
  await removeDir(dir);
});

describe('musictomidi_convert_to_midi', () => {
  it('sends the file to uploadUrl, starts the job and returns jobId and status at once', async () => {
    const path = await writeAudio(dir);
    const mock = mockFetch(startRoutes());
    const mcp = await connect({ fetch: mock.fetch });
    const result = await mcp.call('musictomidi_convert_to_midi', {
      file_path: path,
      model: 'v3',
      startSeconds: 30,
      endSeconds: 75,
      options: { noteBias: -1, quantization: 'grid' },
    });
    await mcp.close();

    assert.equal(result.isError, false, result.text);
    assert.deepEqual(result.json, { jobId: 'e3f4c5', status: 'validating' });
    assert.deepEqual(mock.routes(), [`POST ${API}/files`, `PUT ${FILE_CREATED.uploadUrl}`, `POST ${API}/jobs`]);

    const [files, put, jobs] = mock.calls;
    assert.equal(files.headers.authorization, `Bearer ${KEY}`);
    assert.deepEqual(mock.json(0), { name: 'song.wav' });

    assert.equal(put.headers['content-type'], 'application/octet-stream');
    assert.equal(put.headers.authorization, undefined, 'the key is never sent to the upload URL');
    assert.deepEqual(put.body, await readFile(path));

    assert.equal(jobs.headers.authorization, `Bearer ${KEY}`);
    assert.deepEqual(mock.json(2), {
      fileKey: FILE_CREATED.fileKey,
      operation: 'midi',
      model: 'v3',
      startSeconds: 30,
      endSeconds: 75,
      options: { noteBias: -1, quantization: 'grid' },
    });
    for (const call of mock.calls) assert.equal(call.redirect, 'manual');
    assert.equal(jobs.headers['idempotency-key'], undefined);
  });

  it('sends Idempotency-Key as a header of POST /v1/jobs only', async () => {
    const path = await writeAudio(dir);
    const mock = mockFetch(startRoutes());
    const mcp = await connect({ fetch: mock.fetch });
    const result = await mcp.call('musictomidi_convert_to_midi', { file_path: path, model: 'v2', 'Idempotency-Key': 'order-12345' });
    const tooShort = await mcp.call('musictomidi_convert_to_midi', { file_path: path, model: 'v2', 'Idempotency-Key': 'short' });
    await mcp.close();
    assert.equal(result.isError, false, result.text);
    assert.equal(tooShort.isError, true);
    assert.equal(mock.calls[0].headers['idempotency-key'], undefined);
    assert.equal(mock.calls[1].headers['idempotency-key'], undefined);
    assert.equal(mock.calls[2].headers['idempotency-key'], 'order-12345');
    assert.equal(mock.json(2)['Idempotency-Key'], undefined);
  });

  it('sends only the parameters that were given', async () => {
    const path = await writeAudio(dir);
    const mock = mockFetch(startRoutes());
    const mcp = await connect({ fetch: mock.fetch });
    const result = await mcp.call('musictomidi_convert_to_midi', { file_path: path, model: 'multitrack', stems: ['vocals', 'piano'] });
    await mcp.close();
    assert.equal(result.isError, false, result.text);
    assert.deepEqual(mock.json(2), {
      fileKey: FILE_CREATED.fileKey,
      operation: 'midi',
      model: 'multitrack',
      stems: ['vocals', 'piano'],
    });
  });

  it('returns jobId and status of a test key job (status running, testMode)', async () => {
    const path = await writeAudio(dir);
    const testJob = { jobId: 'test_1a2b', operation: 'midi', model: 'v2', status: 'running', testMode: true, cost: 0, credits: 30, retentionHours: 24 };
    const mock = mockFetch(startRoutes(testJob));
    const mcp = await connect({ fetch: mock.fetch });
    const result = await mcp.call('musictomidi_convert_to_midi', { file_path: path, model: 'v2' });
    await mcp.close();
    assert.deepEqual(result.json, { jobId: 'test_1a2b', status: 'running' });
  });

  it('refuses a model, an option or a parameter that the OpenAPI does not define, before any network call', async () => {
    const path = await writeAudio(dir);
    const mock = mockFetch(startRoutes());
    const mcp = await connect({ fetch: mock.fetch });
    const wrongModel = await mcp.call('musictomidi_convert_to_midi', { file_path: path, model: 'v4' });
    const wrongOption = await mcp.call('musictomidi_convert_to_midi', { file_path: path, model: 'v2', options: { speed: 2 } });
    const wrongParameter = await mcp.call('musictomidi_convert_to_midi', { file_path: path, model: 'v2', url: 'https://x' });
    const outOfRange = await mcp.call('musictomidi_convert_to_midi', { file_path: path, model: 'v2', options: { noteThreshold: 2 } });
    await mcp.close();
    for (const result of [wrongModel, wrongOption, wrongParameter, outOfRange]) assert.equal(result.isError, true);
    assert.equal(mock.calls.length, 0);
  });
});

describe('musictomidi_separate_stems', () => {
  it('sends the file, starts a separation with its parameters and returns jobId and status', async () => {
    const path = await writeAudio(dir);
    const mock = mockFetch(startRoutes({ ...JOB_SEPARATION }));
    const mcp = await connect({ fetch: mock.fetch });
    const result = await mcp.call('musictomidi_separate_stems', {
      file_path: path,
      model: 'separation',
      stems: ['vocals', 'instrumental'],
      formats: ['flac', 'mp3'],
      mp3: true,
    });
    await mcp.close();
    assert.equal(result.isError, false, result.text);
    assert.deepEqual(result.json, { jobId: 'sep_1', status: 'validating' });
    assert.deepEqual(mock.routes(), [`POST ${API}/files`, `PUT ${FILE_CREATED.uploadUrl}`, `POST ${API}/jobs`]);
    assert.deepEqual(mock.json(2), {
      fileKey: FILE_CREATED.fileKey,
      operation: 'separation',
      model: 'separation',
      stems: ['vocals', 'instrumental'],
      formats: ['flac', 'mp3'],
      mp3: true,
    });
  });

  it('refuses a model other than separation and an empty formats list', async () => {
    const path = await writeAudio(dir);
    const mock = mockFetch(startRoutes());
    const mcp = await connect({ fetch: mock.fetch });
    const wrongModel = await mcp.call('musictomidi_separate_stems', { file_path: path, model: 'v2' });
    const noFormat = await mcp.call('musictomidi_separate_stems', { file_path: path, model: 'separation', formats: [] });
    await mcp.close();
    assert.equal(wrongModel.isError, true);
    assert.equal(noFormat.isError, true);
    assert.equal(mock.calls.length, 0);
  });
});

const JOB_SEPARATION = {
  jobId: 'sep_1',
  status: 'validating',
  operation: 'separation',
  model: 'separation',
  queuedAt: '2026-11-07T12:00:00Z',
  retentionHours: 24,
};

describe('Idempotency-Key: the same call again finds the job already started', () => {
  const FILES = `POST ${API}/files`;
  const PUT = `PUT ${FILE_CREATED.uploadUrl}`;
  const JOBS = `POST ${API}/jobs`;
  const STARTED = { status: 202, json: JOB_VALIDATING };
  /** Answer of the API to a replay: HTTP 200, the same jobId, idempotentReplay. */
  const REPLAY = { status: 200, json: { ...JOB_VALIDATING, status: 'running', idempotentReplay: true } };
  const KEY_A = { 'Idempotency-Key': 'retry-0001' };

  for (const [tool, model] of [
    ['musictomidi_convert_to_midi', 'v2'],
    ['musictomidi_separate_stems', 'separation'],
  ]) {
    it(`${tool}: does not send the file again and returns the same job`, async () => {
      const path = await writeAudio(dir, 'again.wav');
      const mock = mockFetch({ ...startRoutes(), [JOBS]: [STARTED, REPLAY] });
      const mcp = await connect({ fetch: mock.fetch });
      const first = await mcp.call(tool, { file_path: path, model, ...KEY_A });
      const second = await mcp.call(tool, { file_path: path, model, ...KEY_A });
      await mcp.close();
      assert.equal(first.isError, false, first.text);
      assert.deepEqual(second.json, { jobId: 'e3f4c5', status: 'running' });
      assert.deepEqual(mock.routes(), [FILES, PUT, JOBS, JOBS]);
      assert.deepEqual(mock.json(3), mock.json(2));
      assert.equal(mock.calls[3].headers['idempotency-key'], 'retry-0001');
    });
  }

  it('after a network error on POST /v1/jobs, the retry starts the job with the file already sent', async () => {
    const path = await writeAudio(dir, 'retry.wav');
    const mock = mockFetch({ ...startRoutes(), [JOBS]: [new TypeError('fetch failed'), STARTED] });
    const mcp = await connect({ fetch: mock.fetch });
    const first = await mcp.call('musictomidi_convert_to_midi', { file_path: path, model: 'v2', ...KEY_A });
    const second = await mcp.call('musictomidi_convert_to_midi', { file_path: path, model: 'v2', ...KEY_A });
    await mcp.close();
    assert.equal(first.isError, true);
    assert.match(first.json.error.message, /^Network error on POST \/v1\/jobs/);
    assert.deepEqual(second.json, { jobId: 'e3f4c5', status: 'validating' });
    assert.deepEqual(mock.routes(), [FILES, PUT, JOBS, JOBS]);
  });

  it('sends the file again when it has changed, with another Idempotency-Key, and without one', async () => {
    const path = await writeAudio(dir, 'changed.wav');
    const created = (n: number) => ({ status: 201, json: { ...FILE_CREATED, fileKey: `uploads/vps-${n}/changed.wav` } });
    const mock = mockFetch({ ...startRoutes(), [FILES]: [1, 2, 3, 4, 5].map(created) });
    const mcp = await connect({ fetch: mock.fetch });
    const call = (args: Record<string, unknown>) =>
      mcp.call('musictomidi_convert_to_midi', { file_path: path, model: 'v2', ...args });
    await call(KEY_A);
    await writeAudio(dir, 'changed.wav', Buffer.from('RIFF....WAVEfmt another, longer sample'));
    const changed = await call(KEY_A);
    const otherKey = await call({ 'Idempotency-Key': 'retry-0002' });
    await call({});
    const noKey = await call({});
    await mcp.close();
    assert.equal(mock.json(5).fileKey, 'uploads/vps-2/changed.wav');
    assert.equal(mock.json(8).fileKey, 'uploads/vps-3/changed.wav');
    assert.equal(mock.json(14).fileKey, 'uploads/vps-5/changed.wav');
    const send = [FILES, PUT, JOBS];
    assert.deepEqual(mock.routes(), [...send, ...send, ...send, ...send, ...send]);
  });

  it('does not remember a file whose upload failed', async () => {
    const path = await writeAudio(dir, 'refused.wav');
    const mock = mockFetch({ ...startRoutes(), [PUT]: [{ status: 403, text: 'refused' }, { status: 200, text: '' }] });
    const mcp = await connect({ fetch: mock.fetch });
    const first = await mcp.call('musictomidi_convert_to_midi', { file_path: path, model: 'v2', ...KEY_A });
    const second = await mcp.call('musictomidi_convert_to_midi', { file_path: path, model: 'v2', ...KEY_A });
    await mcp.close();
    assert.equal(first.json.error.httpStatus, 403);
    assert.equal(second.isError, false, second.text);
    assert.deepEqual(mock.routes(), [FILES, PUT, FILES, PUT, JOBS]);
  });

  it('forgets a file that the API no longer has: the next call sends it again', async () => {
    const path = await writeAudio(dir, 'expired.wav');
    const expired = { status: 410, json: { error: { code: 'file_expired', message: 'Uploaded files are kept 24 hours' } } };
    const mock = mockFetch({ ...startRoutes(), [JOBS]: [STARTED, expired, STARTED] });
    const mcp = await connect({ fetch: mock.fetch });
    const call = () => mcp.call('musictomidi_convert_to_midi', { file_path: path, model: 'v2', ...KEY_A });
    await call();
    const second = await call();
    const third = await call();
    await mcp.close();
    assert.equal(second.json.error.code, 'file_expired');
    assert.equal(third.isError, false, third.text);
    assert.deepEqual(mock.routes(), [FILES, PUT, JOBS, JOBS, FILES, PUT, JOBS]);
  });

  it('sends the file again once the API no longer keeps it (24 hours)', async () => {
    const path = await writeAudio(dir, 'day.wav');
    const mock = mockFetch(startRoutes());
    const clock = fakeClock();
    const mcp = await connect({ fetch: mock.fetch, clock });
    const call = () => mcp.call('musictomidi_convert_to_midi', { file_path: path, model: 'v2', ...KEY_A });
    await call();
    await clock.sleep(24 * 60 * 60 * 1000 - 1);
    await call();
    await clock.sleep(1);
    await call();
    await mcp.close();
    assert.deepEqual(mock.routes(), [FILES, PUT, JOBS, JOBS, FILES, PUT, JOBS]);
  });

  it('two calls at the same time send the file once', async () => {
    const path = await writeAudio(dir, 'twice.wav');
    const mock = mockFetch({ ...startRoutes(), [JOBS]: [STARTED, REPLAY] });
    const mcp = await connect({ fetch: mock.fetch });
    const call = () => mcp.call('musictomidi_convert_to_midi', { file_path: path, model: 'v2', ...KEY_A });
    const results = await Promise.all([call(), call()]);
    await mcp.close();
    for (const result of results) assert.equal(result.json.jobId, 'e3f4c5', result.text);
    assert.deepEqual(mock.routes().sort(), [FILES, PUT, JOBS, JOBS].sort());
  });

  it('an idempotency_conflict of the API says that no job was started and what to do', async () => {
    const path = await writeAudio(dir, 'conflict.wav');
    const conflict = { status: 409, json: { error: { code: 'idempotency_conflict', message: 'Key already used' } } };
    const mock = mockFetch({ ...startRoutes(), [JOBS]: conflict });
    const mcp = await connect({ fetch: mock.fetch });
    const result = await mcp.call('musictomidi_convert_to_midi', { file_path: path, model: 'v2', ...KEY_A });
    await mcp.close();
    assert.equal(result.json.error.code, 'idempotency_conflict');
    assert.match(result.json.error.message, /no job was started/);
    assert.match(result.json.error.message, /musictomidi_list_jobs/);
  });
});

describe('options.timingGrid', () => {
  it('is not exposed: it is refused before any network call, and durationGrid is sent', async () => {
    const path = await writeAudio(dir, 'grid.wav');
    const mock = mockFetch(startRoutes());
    const mcp = await connect({ fetch: mock.fetch });
    const refused = await mcp.call('musictomidi_convert_to_midi', { file_path: path, model: 'v1', options: { timingGrid: 4 } });
    assert.equal(refused.isError, true);
    assert.equal(mock.calls.length, 0);
    const kept = await mcp.call('musictomidi_convert_to_midi', {
      file_path: path,
      model: 'v1',
      options: { quantization: 'legacy', durationGrid: 4 },
    });
    await mcp.close();
    assert.equal(kept.isError, false, kept.text);
    assert.deepEqual(mock.json(2).options, { quantization: 'legacy', durationGrid: 4 });
  });
});
