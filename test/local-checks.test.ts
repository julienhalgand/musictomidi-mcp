import assert from 'node:assert/strict';
import { chmod, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { connect, makeTempDir, mockFetch, removeDir, startRoutes, writeAudio } from './helpers.js';

let dir: string;
before(async () => {
  dir = await makeTempDir();
});
after(async () => {
  await removeDir(dir);
});

describe('missing key', () => {
  for (const env of [{}, { MUSICTOMIDI_API_KEY: '' }]) {
    it(`every tool answers with an error that points to /developers (${JSON.stringify(env)})`, async () => {
      const path = await writeAudio(dir);
      const mock = mockFetch({});
      const mcp = await connect({ env, fetch: mock.fetch });
      const calls: Array<[string, Record<string, unknown>]> = [
        ['musictomidi_convert_to_midi', { file_path: path, model: 'v2' }],
        ['musictomidi_separate_stems', { file_path: path, model: 'separation' }],
        ['musictomidi_get_job', { job_id: 'e3f4c5' }],
        ['musictomidi_download_result', { job_id: 'e3f4c5', output_dir: dir }],
        ['musictomidi_list_jobs', {}],
        ['musictomidi_get_account', {}],
      ];
      for (const [tool, args] of calls) {
        const result = await mcp.call(tool, args);
        assert.equal(result.isError, true, tool);
        assert.match(result.json.error.message, /MUSICTOMIDI_API_KEY/);
        assert.match(result.json.error.message, /https:\/\/musictomidi\.com\/developers/);
      }
      await mcp.close();
      assert.equal(mock.calls.length, 0);
    });
  }
});

describe('local audio file, checked before any network call', () => {
  async function convert(filePath: string) {
    const mock = mockFetch(startRoutes());
    const mcp = await connect({ fetch: mock.fetch });
    const result = await mcp.call('musictomidi_convert_to_midi', { file_path: filePath, model: 'v2' });
    await mcp.close();
    assert.equal(result.isError, true);
    assert.equal(mock.calls.length, 0);
    return result.json.error.message as string;
  }

  it('file not found', async () => {
    const missing = join(dir, 'missing.wav');
    assert.equal(await convert(missing), `File not found: ${missing}`);
  });

  it('empty file', async () => {
    const empty = await writeAudio(dir, 'empty.wav', Buffer.alloc(0));
    assert.equal(await convert(empty), `File is empty: ${empty}`);
  });

  it('a folder is not a file', async () => {
    const folder = join(dir, 'folder.wav');
    await mkdir(folder);
    assert.equal(await convert(folder), `Not a file: ${folder}`);
  });

  it('relative path', async () => {
    assert.equal(await convert('song.wav'), 'file_path must be an absolute path: song.wav');
  });

  it('unreadable file', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async () => {
    const locked = await writeAudio(dir, 'locked.wav');
    await chmod(locked, 0o000);
    try {
      assert.match(await convert(locked), /^File not readable: /);
    } finally {
      await chmod(locked, 0o644);
    }
  });
});
