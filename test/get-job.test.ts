import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { API, KEY, connect, fakeClock, mockFetch } from './helpers.js';

const URL_JOB = `${API}/jobs/e3f4c5`;

const VALIDATING = { status: 'validating', jobId: 'e3f4c5', operation: 'midi', model: 'v2', queuedAt: '2026-11-07T12:00:00Z', retentionHours: 24 };
const RUNNING = { status: 'running', jobId: 'e3f4c5', operation: 'midi', model: 'v2', startedAt: '2026-11-07T11:00:12Z', secondsElapsed: 63, progress: 0.42, stage: 'converting', resultsExpireIn: 86400 };
const RESULTS = { midiUrl: 'https://files.example.com/song.mid', rawMidiUrl: 'https://files.example.com/song.raw.mid', name: 'song', bpm: 124, duration: 214.5, audioUrl: 'https://files.example.com/song.wav' };
const DONE = { status: 'done', jobId: 'e3f4c5', operation: 'midi', model: 'v2', cost: 2, results: RESULTS, resultsExpireIn: 86400, resultsExpireAt: '2026-11-08T11:00:00Z', credits: 28 };

describe('musictomidi_get_job', () => {
  it('without wait_seconds, makes one GET and returns status, progress and stage', async () => {
    const mock = mockFetch({ [`GET ${URL_JOB}`]: { status: 202, json: RUNNING } });
    const clock = fakeClock();
    const mcp = await connect({ fetch: mock.fetch, clock });
    const result = await mcp.call('musictomidi_get_job', { job_id: 'e3f4c5' });
    await mcp.close();
    assert.equal(result.isError, false, result.text);
    assert.deepEqual(result.json, { status: 'running', progress: 0.42, stage: 'converting' });
    assert.equal(mock.calls.length, 1);
    assert.equal(mock.calls[0].headers.authorization, `Bearer ${KEY}`);
    assert.deepEqual(clock.sleeps, []);
  });

  it('with wait_seconds, polls every 3 seconds until done and returns cost and results as sent', async () => {
    const mock = mockFetch({
      [`GET ${URL_JOB}`]: [
        { status: 202, json: VALIDATING },
        { status: 202, json: RUNNING },
        { status: 200, json: DONE },
      ],
    });
    const clock = fakeClock();
    const mcp = await connect({ fetch: mock.fetch, clock });
    const result = await mcp.call('musictomidi_get_job', { job_id: 'e3f4c5', wait_seconds: 30 });
    await mcp.close();
    assert.equal(result.isError, false, result.text);
    assert.deepEqual(result.json, { status: 'done', cost: 2, results: RESULTS });
    assert.equal(mock.calls.length, 3);
    assert.deepEqual(clock.sleeps, [3000, 3000]);
  });

  it('stops at wait_seconds and returns the last status', async () => {
    const mock = mockFetch({ [`GET ${URL_JOB}`]: { status: 202, json: RUNNING } });
    const clock = fakeClock();
    const mcp = await connect({ fetch: mock.fetch, clock });
    const result = await mcp.call('musictomidi_get_job', { job_id: 'e3f4c5', wait_seconds: 10 });
    await mcp.close();
    assert.deepEqual(result.json, { status: 'running', progress: 0.42, stage: 'converting' });
    assert.equal(mock.calls.length, 4);
    assert.deepEqual(clock.sleeps, [3000, 3000, 3000]);
  });

  it('stops polling on failed and on expired', async () => {
    for (const final of [
      { status: 'failed', error: { code: 'job_failed', message: 'The conversion failed' }, jobId: 'e3f4c5', credits: 30 },
      { status: 'expired', error: { code: 'result_expired', message: 'Results are only kept for 24 hours' }, jobId: 'e3f4c5', credits: 30 },
    ]) {
      const mock = mockFetch({ [`GET ${URL_JOB}`]: [{ status: 202, json: RUNNING }, { status: 200, json: final }] });
      const clock = fakeClock();
      const mcp = await connect({ fetch: mock.fetch, clock });
      const result = await mcp.call('musictomidi_get_job', { job_id: 'e3f4c5', wait_seconds: 50 });
      await mcp.close();
      assert.equal(result.json.status, final.status);
      assert.equal(result.json.error.code, final.error.code);
      assert.equal(mock.calls.length, 2);
    }
  });

  it('returns testMode for the sample job of a test key', async () => {
    const mock = mockFetch({ [`GET ${URL_JOB}`]: { status: 200, json: { ...DONE, testMode: true, cost: 0 } } });
    const mcp = await connect({ fetch: mock.fetch });
    const result = await mcp.call('musictomidi_get_job', { job_id: 'e3f4c5' });
    await mcp.close();
    assert.deepEqual(result.json, { status: 'done', cost: 0, results: RESULTS, testMode: true });
  });

  it('refuses wait_seconds above 50 or below 0', async () => {
    const mock = mockFetch({});
    const mcp = await connect({ fetch: mock.fetch });
    const above = await mcp.call('musictomidi_get_job', { job_id: 'e3f4c5', wait_seconds: 51 });
    const below = await mcp.call('musictomidi_get_job', { job_id: 'e3f4c5', wait_seconds: -1 });
    await mcp.close();
    assert.equal(above.isError, true);
    assert.equal(below.isError, true);
    assert.equal(mock.calls.length, 0);
  });

  it('encodes job_id in the path and refuses . and ..', async () => {
    const mock = mockFetch({ [`GET ${API}/jobs/a%2Fb%3Fc`]: { status: 202, json: { ...RUNNING, jobId: 'a/b?c' } } });
    const mcp = await connect({ fetch: mock.fetch });
    const encoded = await mcp.call('musictomidi_get_job', { job_id: 'a/b?c' });
    const dot = await mcp.call('musictomidi_get_job', { job_id: '..' });
    await mcp.close();
    assert.equal(encoded.isError, false, encoded.text);
    assert.equal(dot.isError, true);
    assert.equal(mock.calls.length, 1);
  });
});
