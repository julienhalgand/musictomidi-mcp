import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { VERSION } from '../src/server.js';
import { PACKAGE_ROOT, connect } from './helpers.js';

/** Schema without its descriptions: the descriptions of the tools are rewritten, everything else is the OpenAPI. */
function strip(schema: any): any {
  if (!schema || typeof schema !== 'object') return schema;
  const { description: _text, ...rest } = schema;
  if (rest.items) rest.items = strip(rest.items);
  if (rest.properties) {
    rest.properties = Object.fromEntries(Object.entries(rest.properties).map(([name, value]) => [name, strip(value)]));
  }
  return rest;
}

/** A parameter of the OpenAPI as the tools expose it: options without timingGrid, left out by the owner of the API. */
function exposed(name: string, schema: any): any {
  if (name !== 'options') return schema;
  const { timingGrid: _leftOut, ...properties } = schema.properties;
  return { ...schema, properties };
}

async function readJson(...path: string[]) {
  return JSON.parse(await readFile(join(PACKAGE_ROOT, ...path), 'utf8'));
}

async function listTools() {
  const mcp = await connect();
  const { tools } = await mcp.client.listTools();
  await mcp.close();
  return Object.fromEntries(tools.map((tool) => [tool.name, tool]));
}

describe('tool schemas copied from the OpenAPI', async () => {
  const openapi = await readJson('openapi', 'openapi.json');
  const tools = await listTools();

  it('the server exposes the six tools of the brief and musictomidi_get_prices', () => {
    assert.deepEqual(Object.keys(tools).sort(), [
      'musictomidi_convert_to_midi',
      'musictomidi_download_result',
      'musictomidi_get_account',
      'musictomidi_get_job',
      'musictomidi_get_prices',
      'musictomidi_list_jobs',
      'musictomidi_separate_stems',
    ]);
  });

  for (const [tool, schema] of [
    ['musictomidi_convert_to_midi', 'MidiJobRequest'],
    ['musictomidi_separate_stems', 'SeparationJobRequest'],
  ]) {
    it(`${tool}: every parameter of ${schema} except fileKey, operation and tempoKey, as defined, plus file_path and the Idempotency-Key header`, () => {
      const source = openapi.components.schemas[schema];
      const input = tools[tool].inputSchema as any;
      const expected = Object.keys(source.properties).filter((name) => name !== 'fileKey' && name !== 'operation' && name !== 'tempoKey');
      assert.deepEqual(Object.keys(input.properties).sort(), ['file_path', 'Idempotency-Key', ...expected].sort());
      for (const name of expected) {
        assert.deepEqual(strip(input.properties[name]), strip(exposed(name, source.properties[name])), name);
      }
      const header = openapi.components.parameters.IdempotencyKey;
      assert.deepEqual(strip(input.properties['Idempotency-Key']), header.schema);
      assert.deepEqual(input.required.sort(), ['file_path', 'model']);
      assert.equal(input.additionalProperties, false);
    });
  }

  it('options has every setting of the OpenAPI except timingGrid', () => {
    const source = Object.keys(openapi.components.schemas.MidiJobRequest.properties.options.properties);
    const options = (tools.musictomidi_convert_to_midi.inputSchema as any).properties.options;
    assert.deepEqual(Object.keys(options.properties).sort(), source.filter((name) => name !== 'timingGrid').sort());
    assert.equal(options.additionalProperties, false);
  });

  it('musictomidi_list_jobs: offset and limit as in GET /v1/jobs', () => {
    const parameters = openapi.paths['/v1/jobs'].get.parameters as Array<{ name: string; schema: unknown }>;
    const input = tools.musictomidi_list_jobs.inputSchema as any;
    assert.deepEqual(Object.keys(input.properties).sort(), ['limit', 'offset']);
    for (const parameter of parameters) assert.deepEqual(strip(input.properties[parameter.name]), parameter.schema, parameter.name);
  });

  it('musictomidi_get_job: job_id required, wait_seconds from 0 to 50, 0 by default', () => {
    const input = tools.musictomidi_get_job.inputSchema as any;
    assert.deepEqual(input.required, ['job_id']);
    assert.equal(input.properties.wait_seconds.minimum, 0);
    assert.equal(input.properties.wait_seconds.maximum, 50);
    assert.equal(input.properties.wait_seconds.default, 0);
  });

  it('musictomidi_get_account and musictomidi_get_prices take no parameter', () => {
    for (const name of ['musictomidi_get_account', 'musictomidi_get_prices']) {
      const input = tools[name].inputSchema as any;
      assert.deepEqual(input.properties ?? {}, {}, name);
      assert.equal(input.additionalProperties, false, name);
    }
  });
});

describe('texts of the tools', async () => {
  const tools = await listTools();

  it('tool descriptions are one or two sentences', () => {
    for (const tool of Object.values(tools)) {
      const sentences = tool.description!.split(/(?<=\.)\s+/).filter(Boolean);
      assert.ok(sentences.length >= 1 && sentences.length <= 2, tool.name);
    }
  });

  it('every parameter and every setting has a description', () => {
    for (const tool of Object.values(tools)) {
      for (const [name, parameter] of Object.entries<any>((tool.inputSchema as any).properties ?? {})) {
        assert.ok(parameter.description, `${tool.name}.${name}`);
        for (const [setting, schema] of Object.entries<any>(parameter.properties ?? {})) {
          assert.ok(schema.description, `${tool.name}.${name}.${setting}`);
        }
      }
    }
  });

  it('every setting of options says its models first and its default last', () => {
    const options = (tools.musictomidi_convert_to_midi.inputSchema as any).properties.options.properties;
    const models = /^(All models\.|v1 and v2 \(|v3 and multitrack \(|vocal_transformer |multitrack_transformer )/;
    for (const [name, setting] of Object.entries<any>(options)) {
      assert.match(setting.description, models, name);
      assert.match(setting.description, / Default: [^ ]+\.$/, name);
    }
  });

  it('the two tools that start a job say what they return and which tools come next', () => {
    for (const name of ['musictomidi_convert_to_midi', 'musictomidi_separate_stems']) {
      const text = tools[name].description!;
      for (const word of ['jobId', 'status', 'musictomidi_get_job', 'musictomidi_download_result']) {
        assert.ok(text.includes(word), `${name}: ${word}`);
      }
    }
  });

  it('no description gives a price in credits', () => {
    const texts: string[] = [];
    const collect = (schema: any) => {
      if (!schema || typeof schema !== 'object') return;
      if (typeof schema.description === 'string') texts.push(schema.description);
      for (const value of Object.values(schema.properties ?? {})) collect(value);
    };
    for (const tool of Object.values(tools)) {
      texts.push(tool.description!);
      collect(tool.inputSchema);
    }
    for (const text of texts) assert.doesNotMatch(text, /\d+ credits? per/, text);
  });
});

describe('package.json and server.json', async () => {
  const pkg = await readJson('package.json');
  const server = await readJson('server.json');

  it('package.json has the fields of the brief', () => {
    assert.equal(pkg.name, '@rhiea/musictomidi-mcp');
    assert.equal(pkg.version, '0.1.1');
    assert.equal(pkg.mcpName, 'io.github.julienhalgand/musictomidi');
    assert.deepEqual(pkg.repository, { type: 'git', url: 'https://github.com/julienhalgand/musictomidi-mcp.git' });
    assert.deepEqual(pkg.bin, { 'musictomidi-mcp': 'dist/index.js' });
    assert.deepEqual(pkg.files, ['dist']);
    assert.ok(pkg.scripts.build && pkg.scripts.test);
    assert.equal(VERSION, pkg.version);
  });

  it('server.json matches package.json', () => {
    assert.equal(server.$schema, 'https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json');
    assert.equal(server.name, pkg.mcpName);
    assert.equal(server.version, pkg.version);
    assert.ok(server.description.length <= 100);
    assert.equal(server.packages.length, 1);
    const [npm] = server.packages;
    assert.equal(npm.registryType, 'npm');
    assert.equal(npm.identifier, pkg.name);
    assert.equal(npm.version, pkg.version);
    assert.deepEqual(npm.transport, { type: 'stdio' });
    const key = npm.environmentVariables.find((variable: { name: string }) => variable.name === 'MUSICTOMIDI_API_KEY');
    assert.equal(key.isRequired, true);
    assert.equal(key.isSecret, true);
  });
});
