import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { API, KEY, connect, mockFetch } from './helpers.js';

const PAGE = {
  jobs: [
    { jobId: 'e3f4c5', createdAt: '2026-11-07T12:00:00Z', model: 'v2', history: 'v2', cost: 2, status: 'done', audioName: 'song.wav', test: false },
  ],
  offset: 10,
  limit: 5,
  more: true,
};

const ACCOUNT = {
  credits: 30,
  plan: 'user',
  email: 'you@example.com',
  mode: 'test',
  quotas: { maxApiKeys: 5, uploadUrlTtlSeconds: 3600, fileAndResultRetentionHours: 24 },
  prices: [{ model: 'v2', creditsPerSegment: 1, segmentSeconds: 60 }],
};

describe('musictomidi_list_jobs', () => {
  it('sends offset and limit and returns the page as the API sends it', async () => {
    const mock = mockFetch({ [`GET ${API}/jobs?offset=10&limit=5`]: { status: 200, json: PAGE } });
    const mcp = await connect({ fetch: mock.fetch });
    const result = await mcp.call('musictomidi_list_jobs', { offset: 10, limit: 5 });
    await mcp.close();
    assert.equal(result.isError, false, result.text);
    assert.deepEqual(result.json, PAGE);
    assert.equal(mock.calls[0].headers.authorization, `Bearer ${KEY}`);
  });

  it('sends no query parameter when none is given', async () => {
    const mock = mockFetch({ [`GET ${API}/jobs`]: { status: 200, json: { ...PAGE, offset: 0, limit: 1000 } } });
    const mcp = await connect({ fetch: mock.fetch });
    const result = await mcp.call('musictomidi_list_jobs');
    await mcp.close();
    assert.equal(result.isError, false, result.text);
  });

  it('refuses a limit above 1000 or a negative offset', async () => {
    const mock = mockFetch({});
    const mcp = await connect({ fetch: mock.fetch });
    const limit = await mcp.call('musictomidi_list_jobs', { limit: 1001 });
    const offset = await mcp.call('musictomidi_list_jobs', { offset: -1 });
    await mcp.close();
    assert.equal(limit.isError, true);
    assert.equal(offset.isError, true);
    assert.equal(mock.calls.length, 0);
  });
});

describe('musictomidi_get_account', () => {
  it('returns the credits and the quotas', async () => {
    const mock = mockFetch({ [`GET ${API}/account`]: { status: 200, json: ACCOUNT } });
    const mcp = await connect({ fetch: mock.fetch });
    const result = await mcp.call('musictomidi_get_account');
    await mcp.close();
    assert.deepEqual(result.json, { credits: 30, quotas: ACCOUNT.quotas });
  });
});

describe('MUSICTOMIDI_API_URL', () => {
  it('replaces the base URL', async () => {
    const mock = mockFetch({ 'GET http://localhost:8787/v1/account': { status: 200, json: ACCOUNT } });
    const mcp = await connect({ env: { MUSICTOMIDI_API_KEY: KEY, MUSICTOMIDI_API_URL: 'http://localhost:8787/v1/' }, fetch: mock.fetch });
    const result = await mcp.call('musictomidi_get_account');
    await mcp.close();
    assert.equal(result.isError, false, result.text);
    assert.equal(mock.calls.length, 1);
  });
});

describe('musictomidi_get_prices', () => {
  it('returns the prices as the API sends them', async () => {
    const prices = [
      { model: 'v2', creditsPerSegment: 1, segmentSeconds: 60 },
      { model: 'separation', creditsPerSegment: 1, segmentSeconds: 30 },
    ];
    const mock = mockFetch({ [`GET ${API}/account`]: { status: 200, json: { ...ACCOUNT, prices } } });
    const mcp = await connect({ fetch: mock.fetch });
    const result = await mcp.call('musictomidi_get_prices');
    await mcp.close();
    assert.equal(result.isError, false, result.text);
    assert.deepEqual(result.json, { prices });
    assert.deepEqual(mock.routes(), [`GET ${API}/account`]);
    assert.equal(mock.calls[0].headers.authorization, `Bearer ${KEY}`);
  });

  it('an account answer without prices is an unexpected response', async () => {
    const { prices: _prices, ...withoutPrices } = ACCOUNT;
    const mock = mockFetch({ [`GET ${API}/account`]: { status: 200, json: withoutPrices } });
    const mcp = await connect({ fetch: mock.fetch });
    const result = await mcp.call('musictomidi_get_prices');
    await mcp.close();
    assert.equal(result.isError, true);
    assert.equal(result.json.error.httpStatus, 200);
    assert.equal(result.json.error.body, JSON.stringify(withoutPrices));
  });
});
