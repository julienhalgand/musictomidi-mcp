import assert from 'node:assert/strict';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { API, connect, makeTempDir, mockFetch, removeDir } from './helpers.js';

const URL_JOB = `${API}/jobs/e3f4c5`;
const F = 'https://files.example.com';

function done(results: unknown) {
  return { [`GET ${URL_JOB}`]: { status: 200, json: { status: 'done', jobId: 'e3f4c5', cost: 2, results, resultsExpireIn: 86400, credits: 28 } } };
}

let dir: string;
before(async () => {
  dir = await makeTempDir();
});
after(async () => {
  await removeDir(dir);
});

describe('musictomidi_download_result', () => {
  it('writes the MIDI results with the names of the /developers examples, without the key', async () => {
    const out = join(dir, 'midi', 'new-folder');
    const mock = mockFetch({
      ...done({ midiUrl: `${F}/a.mid?sig=1`, rawMidiUrl: `${F}/b.mid?sig=2`, stemUrl: `${F}/voice.flac?sig=3`, audioUrl: `${F}/c?sig=4`, name: 'song', audioName: 'song.wav' }),
      [`GET ${F}/a.mid?sig=1`]: { status: 200, text: 'MIDI' },
      [`GET ${F}/b.mid?sig=2`]: { status: 200, text: 'RAW' },
      [`GET ${F}/voice.flac?sig=3`]: { status: 200, text: 'STEM' },
      [`GET ${F}/c?sig=4`]: { status: 200, text: 'AUDIO' },
    });
    const mcp = await connect({ fetch: mock.fetch });
    const result = await mcp.call('musictomidi_download_result', { job_id: 'e3f4c5', output_dir: out });
    await mcp.close();
    assert.equal(result.isError, false, result.text);
    assert.deepEqual(result.json, {
      written: ['song.mid', 'song.raw.mid', 'song.stem.flac', 'song.original.wav'].map((name) => join(out, name)),
    });
    assert.equal(await readFile(join(out, 'song.mid'), 'utf8'), 'MIDI');
    assert.equal(await readFile(join(out, 'song.original.wav'), 'utf8'), 'AUDIO');
    for (const call of mock.calls.slice(1)) {
      assert.equal(call.headers.authorization, undefined);
      assert.equal(call.redirect, 'manual');
    }
  });

  it('writes the stems as <stem>.flac and <stem>.mp3', async () => {
    const out = join(dir, 'stems');
    const mock = mockFetch({
      ...done({ stems: [{ name: 'vocals', url: `${F}/v.flac`, mp3Url: `${F}/v.mp3` }, { name: 'instrumental', url: `${F}/i.flac` }] }),
      [`GET ${F}/v.flac`]: { status: 200, text: '1' },
      [`GET ${F}/v.mp3`]: { status: 200, text: '2' },
      [`GET ${F}/i.flac`]: { status: 200, text: '3' },
    });
    const mcp = await connect({ fetch: mock.fetch });
    const result = await mcp.call('musictomidi_download_result', { job_id: 'e3f4c5', output_dir: out });
    await mcp.close();
    assert.deepEqual(result.json.written, ['vocals.flac', 'vocals.mp3', 'instrumental.flac'].map((name) => join(out, name)));
  });

  it('never overwrites: adds (1), (2)…', async () => {
    const out = join(dir, 'existing');
    const mock = mockFetch({ ...done({ midiUrl: `${F}/a.mid`, name: 'song' }), [`GET ${F}/a.mid`]: { status: 200, text: 'NEW' } });
    const mcp = await connect({ fetch: mock.fetch });
    await mcp.call('musictomidi_download_result', { job_id: 'e3f4c5', output_dir: out });
    await writeFile(join(out, 'song (1).mid'), 'OTHER');
    const third = await mcp.call('musictomidi_download_result', { job_id: 'e3f4c5', output_dir: out });
    await mcp.close();
    assert.deepEqual(third.json.written, [join(out, 'song (2).mid')]);
    assert.equal(await readFile(join(out, 'song (1).mid'), 'utf8'), 'OTHER');
    assert.deepEqual((await readdir(out)).sort(), ['song (1).mid', 'song (2).mid', 'song.mid']);
  });

  it('goes on after a failed file and returns the paths written and the errors', async () => {
    const out = join(dir, 'partial');
    const mock = mockFetch({
      ...done({ midiUrl: `${F}/a.mid`, rawMidiUrl: `${F}/b.mid`, name: 'song' }),
      [`GET ${F}/a.mid`]: { status: 403, text: 'expired signature' },
      [`GET ${F}/b.mid`]: { status: 200, text: 'RAW' },
    });
    const mcp = await connect({ fetch: mock.fetch });
    const result = await mcp.call('musictomidi_download_result', { job_id: 'e3f4c5', output_dir: out });
    await mcp.close();
    assert.deepEqual(result.json.written, [join(out, 'song.raw.mid')]);
    assert.equal(result.json.errors[0].field, 'midiUrl');
    assert.equal(result.json.errors[0].httpStatus, 403);
    assert.equal(result.json.errors[0].body, 'expired signature');
    assert.deepEqual(await readdir(out), ['song.raw.mid']);
  });

  it('replaces the characters not allowed in a file name', async () => {
    const out = join(dir, 'unsafe');
    const mock = mockFetch({ ...done({ midiUrl: `${F}/a.mid`, name: '../x:y' }), [`GET ${F}/a.mid`]: { status: 200, text: 'M' } });
    const mcp = await connect({ fetch: mock.fetch });
    const result = await mcp.call('musictomidi_download_result', { job_id: 'e3f4c5', output_dir: out });
    await mcp.close();
    assert.deepEqual(result.json.written, [join(out, '.._x_y.mid')]);
  });

  it('refuses a job that is not done, and a relative output_dir', async () => {
    const mock = mockFetch({ [`GET ${URL_JOB}`]: { status: 202, json: { status: 'running', jobId: 'e3f4c5', progress: 0.5 } } });
    const mcp = await connect({ fetch: mock.fetch });
    const running = await mcp.call('musictomidi_download_result', { job_id: 'e3f4c5', output_dir: join(dir, 'never') });
    const relative = await mcp.call('musictomidi_download_result', { job_id: 'e3f4c5', output_dir: 'out' });
    await mcp.close();
    assert.equal(running.isError, true);
    assert.match(running.json.error.message, /not done \(status: running\)/);
    assert.equal(relative.isError, true);
    assert.equal(mock.calls.length, 1);
  });
});
