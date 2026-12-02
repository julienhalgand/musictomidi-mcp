import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, describe, it } from 'node:test';
import {
  API,
  FILE_CREATED,
  KEY,
  connect,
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
    assert.deepEqual(result.json, { jobId: 'e3f4c5', status: 'validating', fileKey: FILE_CREATED.fileKey });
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
    assert.deepEqual(result.json, { jobId: 'test_1a2b', status: 'running', fileKey: FILE_CREATED.fileKey });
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
    assert.deepEqual(result.json, { jobId: 'sep_1', status: 'validating', fileKey: FILE_CREATED.fileKey });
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
