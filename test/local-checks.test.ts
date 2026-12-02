import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmod, mkdir } from 'node:fs/promises';
import { userInfo } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { MAX_FILE_BYTES, checkInputFile } from '../src/files.js';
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
        ['musictomidi_get_prices', {}],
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

  it('a file larger than 4 GB is refused, a file of exactly the limit is accepted', async () => {
    // The limit is a parameter of the check: no 4 GB file is written for the test.
    const big = await writeAudio(dir, 'big.wav', Buffer.alloc(11));
    assert.equal(MAX_FILE_BYTES, 4 * 1024 ** 3);
    await assert.rejects(checkInputFile(big, 10), { message: `File is larger than 4 GB: ${big}` });
    assert.equal((await checkInputFile(big, 11)).size, 11);
  });

  it('a folder is not a file', async () => {
    const folder = join(dir, 'folder.wav');
    await mkdir(folder);
    assert.equal(await convert(folder), `Not a file: ${folder}`);
  });

  it('relative path', async () => {
    assert.equal(await convert('song.wav'), 'file_path must be an absolute path: song.wav');
  });

  // Reading is forbidden with icacls on Windows and with chmod elsewhere (root reads everything: skipped).
  it('unreadable file', { skip: process.platform !== 'win32' && process.getuid?.() === 0 }, async () => {
    const locked = await writeAudio(dir, 'locked.wav');
    const windows = process.platform === 'win32';
    const icacls = (...rule: string[]) => execFileSync('icacls', [locked, ...rule], { stdio: 'ignore' });
    if (windows) icacls('/deny', `${userInfo().username}:(R)`);
    else await chmod(locked, 0o000);
    try {
      assert.match(await convert(locked), /^File not readable: /);
    } finally {
      if (windows) icacls('/remove:d', userInfo().username);
      else await chmod(locked, 0o644);
    }
  });
});
