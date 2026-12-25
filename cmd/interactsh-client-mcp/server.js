import { createServer } from 'node:http';
import { open } from 'node:fs/promises';
import { timingSafeEqual } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';

const windowSize = 8 * 1024 * 1024;

// Read one bounded snapshot. Ignore partial records at either edge.
export async function snapshot(path, protocol, limit, bytes = windowSize) {
  const file = await open(path, 'r');
  let text, truncated;
  try {
    const { size } = await file.stat();
    // Include one preceding byte so a line starting exactly at the boundary survives.
    const offset = Math.max(0, size - bytes - 1);
    const buf = Buffer.alloc(size - offset);
    const { bytesRead } = await file.read(buf, 0, buf.length, offset);
    text = buf.toString('utf8', 0, bytesRead);
    truncated = size > bytes;
  } finally {
    await file.close();
  }
  const lines = text.split('\n');
  lines.pop();
  if (truncated) lines.shift();
  const counts = Object.create(null);
  const events = [];
  let skipped = 0;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].trim()) continue;
    try {
      const row = JSON.parse(lines[i]);
      const type = row.protocol.toLowerCase();
      if (!/^[a-z0-9_-]{1,32}$/.test(type) || typeof row.timestamp !== 'string') {
        skipped++;
        continue;
      }
      const timestamp = new Date(row.timestamp).toISOString();
      counts[type] = (counts[type] ?? 0) + 1;
      if (events.length < limit && (!protocol || protocol === type)) {
        events.push({ protocol: type, timestamp });
      }
    } catch {
      skipped++;
    }
  }
  return { counts, events, skipped, truncated };
}

function tools(path) {
  const server = new McpServer({ name: 'interactsh-client-mcp', version: '1.0.0' });
  const annotations = { readOnlyHint: true, openWorldHint: false };
  async function query({ protocol, limit }) {
    try {
      const result = await snapshot(path, protocol, limit);
      if (!limit) delete result.events;
      return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result };
    } catch {
      return { isError: true, content: [{ type: 'text', text: 'Cannot read events.jsonl' }] };
    }
  }
  server.registerTool('interaction_summary', {
    description: 'Count interactions by protocol in the last 8 MiB of the local JSONL export.',
    annotations, inputSchema: {}
  }, () => query({ limit: 0 }));
  server.registerTool('list_interactions', {
    description: 'Latest events in reverse file order. Only events are filtered. Counts cover the entire 8 MiB window.',
    annotations,
    inputSchema: {
      protocol: z.string().regex(/^[a-zA-Z0-9_-]{1,32}$/).toLowerCase().optional(),
      limit: z.number().int().min(1).max(100).default(20)
    }
  }, query);
  return server;
}

export function service(token, path) {
  if (!token || token.length < 32 || /\s/.test(token)) throw new Error('Set MCP_TOKEN to at least 32 non-space characters');
  const expected = Buffer.from('Bearer ' + token);
  return createServer({ requestTimeout: 15000 }, async (req, res) => {
    if (req.url === '/healthz' && req.method === 'GET') return res.writeHead(200).end('ok');
    if (req.url !== '/mcp') return res.writeHead(404).end();
    if (req.headers.origin !== undefined) return res.writeHead(403).end();
    const auth = Buffer.from(req.headers.authorization ?? '');
    if (auth.length !== expected.length || !timingSafeEqual(auth, expected)) {
      return res.writeHead(401, { 'WWW-Authenticate': 'Bearer' }).end();
    }
    if (req.method !== 'POST') return res.writeHead(405, { Allow: 'POST' }).end();
    const server = tools(path);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined, enableJsonResponse: true
    });
    res.once('close', () => void server.close());
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res);
    } catch {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    }
  });
}

if (import.meta.main) {
  service(process.env.MCP_TOKEN, './data/events.jsonl').listen(8080, process.env.MCP_HOST ?? '127.0.0.1');
}
