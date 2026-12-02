import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { LATEST_PROTOCOL_VERSION } from '@modelcontextprotocol/sdk/types.js';
import { PACKAGE_ROOT } from './helpers.js';

describe('stdio', () => {
  it('writes only MCP messages on stdout, and logs on stderr', async () => {
    const entry = join(PACKAGE_ROOT, 'build-test', 'src', 'index.js');
    // No key: the tool answers before any network call.
    const env = { ...process.env, MUSICTOMIDI_API_KEY: '' };
    const child = spawn(process.execPath, [entry], { env, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));

    const messages = [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: LATEST_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'test', version: '0' } } },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'musictomidi_get_account', arguments: {} } },
    ];
    for (const message of messages) child.stdin.write(`${JSON.stringify(message)}\n`);

    const deadline = Date.now() + 15_000;
    while (!stdout.includes('"id":3') && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
    child.stdin.end();
    child.kill();

    const lines = stdout.split('\n').filter((line) => line.trim() !== '');
    assert.equal(lines.length, 3, stdout);
    const answers = lines.map((line) => JSON.parse(line));
    for (const answer of answers) assert.equal(answer.jsonrpc, '2.0');
    assert.deepEqual(answers.map((answer) => answer.id), [1, 2, 3]);
    assert.equal(answers[2].result.isError, true);
    assert.match(answers[2].result.content[0].text, /https:\/\/musictomidi\.com\/developers/);
    assert.match(stderr, /musictomidi_get_account: MUSICTOMIDI_API_KEY is not set/);
  });
});
