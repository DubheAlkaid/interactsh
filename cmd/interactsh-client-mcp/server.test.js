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
  const row = (protocol, address, request = 'SECRET') => JSON.stringify({
    protocol, timestamp, 'remote-address': address, 'raw-request': request
  });
  const body = '内容\r\n\r\nHost: example.org\r\n';
  const request = 'POST /a%2Fb?k=1&k=a+b HTTP/1.1\r\nHost: example.com:80\r\n' +
    'user-agent: Test/1.0\r\nCookie: SECRET\r\n\r\n' + body;
  const lines = [row('dns'), 'bad', row('HTTP', '192.0.2.7', request),
    row('dns', '2001:db8::1', ';; QUESTION SECTION:\n;example.com.\tIN A\n'), row('smtp')].join('\n');
  await writeFile(path, lines);
  assert.deepEqual((await summary()).structuredContent, {
    counts: { dns: 2, http: 1 }, skipped: 1, truncated: false
  });
  const list = args => client.callTool({ name: 'list_interactions', arguments: args });
  const result = await list({ protocol: 'HTTP', limit: 1 });
  assert.deepEqual(result.structuredContent.events, [{
    protocol: 'http', timestamp, ip: '192.0.2.7', hostname: 'example.com',
    path: '/a%2Fb', query: 'k=1&k=a+b', ua: 'Test/1.0', body
  }]);
  assert.equal((await list({})).structuredContent.events[0].hostname, 'example.com');
  assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
  assert.ok(!JSON.stringify(result).includes('SECRET'));
  assert.equal((await list({ limit: 101 })).isError, true);
  const ips = async () => (await list({})).structuredContent.events.map(event => event.ip);
  assert.deepEqual(await ips(), ['2001:db8::1', '192.0.2.7', null]);
  assert.equal((await snapshot(path, null, 1, lines.length - 4)).counts.dns, 1);
  await writeFile(path, [row('ldap', '192.0.2.8:1234'), row('ldap', '[2001:db8::2]:5678'),
    row('http', 'invalid'), ''].join('\n'));
  assert.deepEqual(await ips(), [null, '2001:db8::2', '192.0.2.8']);
  await writeFile(path, row('https', undefined, 'GET / HTTP/2.0\nHost: [2001:db8::1]:443\n\n') + '\n');
  assert.deepEqual((await list({})).structuredContent.events, [{
    protocol: 'https', timestamp, ip: null, hostname: '2001:db8::1',
    path: '/', query: '', ua: null, body: ''
  }]);
});
