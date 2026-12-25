import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { service, snapshot } from './server.js';

test('authenticated Streamable HTTP and redacted JSONL tools', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ish-'));
  const path = join(dir, 'events.jsonl');
  const token = 'x'.repeat(32);
  assert.throws(() => service('', path));
  const server = service(token, path).listen(0, '127.0.0.1');
  t.after(async () => {
    server.close();
    await rm(dir, { recursive: true });
  });
  await once(server, 'listening');
  const url = new URL('http://127.0.0.1:' + server.address().port + '/mcp');
  const headers = { Authorization: 'Bearer ' + token };
  assert.equal((await fetch(url)).status, 401);
  assert.equal((await fetch(url, { headers: { ...headers, Origin: 'https://example.org' } })).status, 403);
  assert.equal((await fetch(new URL('/healthz', url))).status, 200);
  const client = new Client({ name: 'test', version: '1' });
  t.after(() => client.close());
  await client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers } }));
  assert.equal((await client.listTools()).tools.length, 2);
  const summary = () => client.callTool({ name: 'interaction_summary', arguments: {} });
  assert.equal((await summary()).isError, true);
  const timestamp = '2026-01-01T00:00:00.000Z';
  const row = protocol => JSON.stringify({ protocol, timestamp, 'raw-request': 'SECRET' });
  const lines = [row('dns'), 'bad', row('HTTP'), row('dns'), row('smtp')].join('\n');
  await writeFile(path, lines);
  assert.deepEqual((await summary()).structuredContent, {
    counts: { dns: 2, http: 1 }, skipped: 1, truncated: false
  });
  const list = args => client.callTool({ name: 'list_interactions', arguments: args });
  const result = await list({ protocol: 'HTTP', limit: 1 });
  assert.deepEqual(result.structuredContent.events, [{ protocol: 'http', timestamp }]);
  assert.ok(!JSON.stringify(result).includes('SECRET'));
  assert.equal((await list({ limit: 101 })).isError, true);
  assert.equal((await list({})).structuredContent.events.length, 3);
  assert.equal((await snapshot(path, null, 1, lines.length - 4)).counts.dns, 1);
});
