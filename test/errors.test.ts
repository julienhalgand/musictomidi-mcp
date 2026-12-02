import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { API, FILE_CREATED, KEY, connect, makeTempDir, mockFetch, removeDir, writeAudio } from './helpers.js';

/** error.code of HTTP error responses: OpenAPI and error table of /developers. */
const HTTP_CODES: Array<[string, number]> = [
  ['missing_api_key', 401],
  ['invalid_api_key', 401],
  ['revoked_api_key', 401],
  ['rate_limited', 429],
  ['unknown_model', 400],
  ['option_not_supported', 400],
  ['option_out_of_range', 400],
  ['invalid_request', 400],
  ['file_not_found', 404],
  ['file_forbidden', 403],
  ['file_expired', 410],
  ['file_too_large', 413],
  ['idempotency_conflict', 409],
  ['idempotency_in_progress', 409],
  ['job_not_found', 404],
  ['upstream_error', 502],
  ['storage_unavailable', 502],
];

/** error.code of failed and expired jobs: JobFailed and JobExpired of the OpenAPI. */
const JOB_CODES: Array<[string, string]> = [
  ['job_failed', 'failed'],
  ['input_file_error', 'failed'],
  ['audio_too_long', 'failed'],
  ['invalid_request', 'failed'],
  ['insufficient_credits', 'failed'],
  ['upstream_error', 'failed'],
  ['internal_error', 'failed'],
  ['result_expired', 'expired'],
];

const URL_JOB = `${API}/jobs/e3f4c5`;

describe('error.code of an HTTP error response', () => {
  for (const [code, status] of HTTP_CODES) {
    it(`${code} (${status}) gives a clear message and keeps the code`, async () => {
      const mock = mockFetch({ [`GET ${API}/account`]: { status, json: { error: { code, message: `api says ${code}` } } } });
      const mcp = await connect({ fetch: mock.fetch });
      const result = await mcp.call('musictomidi_get_account');
      await mcp.close();
      assert.equal(result.isError, true);
      assert.equal(result.json.error.code, code);
      assert.equal(result.json.error.httpStatus, status);
      assert.equal(result.json.error.apiMessage, `api says ${code}`);
      assert.match(result.json.error.message, /^[A-Z].+\.$/);
      assert.doesNotMatch(result.json.error.message, /api says/);
    });
  }

  it('insufficient_credits gives the cost and the balance from error.details, and the site link', async () => {
    const mock = mockFetch({
      [`GET ${API}/account`]: {
        status: 400,
        json: { error: { code: 'insufficient_credits', message: 'You need 2 credits, but you have only 1.', details: { cost: 2, credits: 1 } } },
      },
    });
    const mcp = await connect({ fetch: mock.fetch });
    const result = await mcp.call('musictomidi_get_account');
    await mcp.close();
    assert.equal(result.json.error.code, 'insufficient_credits');
    assert.equal(
      result.json.error.message,
      'Not enough credits for this job (the job costs 2 credits, the balance is 1 credit). Get credits on https://musictomidi.com.',
    );
    assert.deepEqual(result.json.error.details, { cost: 2, credits: 1 });
  });

  it('an unknown code keeps the code and the API message', async () => {
    const mock = mockFetch({ [`GET ${API}/account`]: { status: 400, json: { error: { code: 'brand_new_code', message: 'Something new' } } } });
    const mcp = await connect({ fetch: mock.fetch });
    const result = await mcp.call('musictomidi_get_account');
    await mcp.close();
    assert.equal(result.json.error.code, 'brand_new_code');
    assert.equal(result.json.error.apiMessage, 'Something new');
    assert.match(result.json.error.message, /brand_new_code/);
  });
});

describe('error.code of a failed or expired job', () => {
  for (const [code, status] of JOB_CODES) {
    it(`${code} gives a clear message and keeps the code`, async () => {
      const job = { status, error: { code, message: `api says ${code}` }, jobId: 'e3f4c5', credits: 30 };
      const mock = mockFetch({ [`GET ${URL_JOB}`]: { status: 200, json: job } });
      const mcp = await connect({ fetch: mock.fetch });
      const result = await mcp.call('musictomidi_get_job', { job_id: 'e3f4c5' });
      await mcp.close();
      assert.equal(result.isError, false, result.text);
      assert.equal(result.json.status, status);
      assert.equal(result.json.error.code, code);
      assert.equal(result.json.error.apiMessage, `api says ${code}`);
      assert.match(result.json.error.message, /^[A-Z].+\.$/);
      assert.doesNotMatch(result.json.error.message, /api says/);
    });
  }

  it('insufficient_credits gives the balance of the job and the site link', async () => {
    const job = { status: 'failed', error: { code: 'insufficient_credits', message: 'Not enough credits' }, jobId: 'e3f4c5', credits: 1 };
    const mock = mockFetch({ [`GET ${URL_JOB}`]: { status: 200, json: job } });
    const mcp = await connect({ fetch: mock.fetch });
    const result = await mcp.call('musictomidi_get_job', { job_id: 'e3f4c5' });
    await mcp.close();
    assert.equal(
      result.json.error.message,
      'Not enough credits for this job (the balance is 1 credit). Get credits on https://musictomidi.com.',
    );
  });

  it('insufficient_credits also gives the cost when the API sends it in error.details', async () => {
    const job = {
      status: 'failed',
      error: { code: 'insufficient_credits', message: 'You need 4 credits', details: { cost: 4, credits: 3 } },
      jobId: 'e3f4c5',
      credits: 3,
    };
    const mock = mockFetch({ [`GET ${URL_JOB}`]: { status: 200, json: job } });
    const mcp = await connect({ fetch: mock.fetch });
    const result = await mcp.call('musictomidi_get_job', { job_id: 'e3f4c5' });
    await mcp.close();
    assert.match(result.json.error.message, /the job costs 4 credits, the balance is 3 credits/);
  });
});

describe('network errors and unexpected HTTP responses', () => {
  let dir: string;
  before(async () => {
    dir = await makeTempDir();
  });
  after(async () => {
    await removeDir(dir);
  });

  it('an unexpected response gives the HTTP code and the body cut to 500 characters', async () => {
    const body = `<html>${'x'.repeat(1000)}</html>`;
    const mock = mockFetch({ [`GET ${API}/account`]: { status: 500, text: body } });
    const mcp = await connect({ fetch: mock.fetch });
    const result = await mcp.call('musictomidi_get_account');
    await mcp.close();
    assert.equal(result.isError, true);
    assert.equal(result.json.error.httpStatus, 500);
    assert.equal(result.json.error.body, body.slice(0, 500));
  });

  it('a 2xx answer that is not JSON is unexpected', async () => {
    const mock = mockFetch({ [`GET ${API}/account`]: { status: 200, text: 'OK' } });
    const mcp = await connect({ fetch: mock.fetch });
    const result = await mcp.call('musictomidi_get_account');
    await mcp.close();
    assert.equal(result.json.error.httpStatus, 200);
    assert.equal(result.json.error.body, 'OK');
  });

  it('a redirect is not followed: it is an unexpected response', async () => {
    const mock = mockFetch({ [`GET ${API}/account`]: { status: 302, text: 'moved', headers: { location: 'https://elsewhere.example.com/' } } });
    const mcp = await connect({ fetch: mock.fetch });
    const result = await mcp.call('musictomidi_get_account');
    await mcp.close();
    assert.equal(result.json.error.httpStatus, 302);
    assert.equal(mock.calls.length, 1);
  });

  it('a network error names the request and its cause', async () => {
    const failure = new TypeError('fetch failed', { cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) });
    const mock = mockFetch({ [`GET ${API}/account`]: failure });
    const mcp = await connect({ fetch: mock.fetch });
    const result = await mcp.call('musictomidi_get_account');
    await mcp.close();
    assert.equal(result.json.error.message, 'Network error on GET /v1/account: fetch failed (ECONNREFUSED)');
  });

  it('a refused upload gives the HTTP code and body, and starts no job', async () => {
    const path = await writeAudio(dir);
    const xml = '<?xml version="1.0"?><Error><Code>SignatureDoesNotMatch</Code></Error>';
    const mock = mockFetch({
      [`POST ${API}/files`]: { status: 201, json: FILE_CREATED },
      [`PUT ${FILE_CREATED.uploadUrl}`]: { status: 403, text: xml },
    });
    const mcp = await connect({ fetch: mock.fetch });
    const result = await mcp.call('musictomidi_convert_to_midi', { file_path: path, model: 'v2' });
    await mcp.close();
    assert.equal(result.isError, true);
    assert.equal(result.json.error.httpStatus, 403);
    assert.equal(result.json.error.body, xml);
    assert.equal(mock.calls.length, 2);
  });
});

describe('the key never appears', () => {
  it('in an error message, a body, a detail or a log line, even when the API sends it back', async () => {
    const mock = mockFetch({
      [`GET ${API}/account`]: { status: 401, json: { error: { code: 'invalid_api_key', message: `Unknown key ${KEY}`, details: { key: KEY } } } },
      [`GET ${API}/jobs`]: { status: 500, text: `trace: Authorization: Bearer ${KEY} ${encodeURIComponent(KEY)}` },
    });
    const mcp = await connect({ fetch: mock.fetch });
    const first = await mcp.call('musictomidi_get_account');
    const second = await mcp.call('musictomidi_list_jobs');
    await mcp.close();
    for (const text of [first.text, second.text, ...mcp.logs]) {
      assert.equal(text.includes(KEY), false, text);
      assert.equal(text.includes(encodeURIComponent(KEY)), false, text);
    }
    assert.match(first.text, /\[redacted\]/);
  });

  it('in the error of an invalid key value', async () => {
    // The simulated fetch builds the headers like fetch does: the invalid value is refused with its text.
    const badKey = 'mtm_test_bad\nkey_value';
    const mcp = await connect({ env: { MUSICTOMIDI_API_KEY: badKey }, fetch: mockFetch({}).fetch });
    const result = await mcp.call('musictomidi_get_account');
    await mcp.close();
    assert.equal(result.isError, true);
    assert.equal(result.text.includes('mtm_test_bad'), false, result.text);
    assert.equal(result.text.includes(JSON.stringify(badKey).slice(1, -1)), false, result.text);
  });
});
