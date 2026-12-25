// Self-contained simulator. Only the built-in timer can generate records.
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';

export function simulation({ ttl = 60, capacity = 4096, segment = 512 } = {}) {
  if (![ttl, capacity, segment].every(Number.isSafeInteger) ||
      ttl < 1 || capacity < segment || segment < 128 || capacity > 1048576) {
    throw new RangeError('Expected ttl >= 1 and 128 <= segment <= capacity <= 1048576');
  }
  const run = randomUUID();
  const blocks = [];
  let now = 0, last = 0, dropped = 0, bytes = 0, rotations = 0;
  const cursor = n => run + ':' + n;
  const error = (code, message) => ({ ok: false, error: { code, message } });

  function discard() {
    const first = blocks[0];
    const line = first.lines.shift();
    first.size -= line.length;
    bytes -= line.length;
    dropped++;
    if (!first.lines.length) blocks.shift();
  }

  function tick() {
    now++;
    while (blocks.length && JSON.parse(blocks[0].lines[0]).second <= now - ttl) discard();
    if (now % 2) return;
    // Generated fields are ASCII, so string length equals JSONL byte length.
    const line = JSON.stringify({ id: cursor(++last), second: now, kind: 'timer' }) + '\n';
    let block = blocks.at(-1);
    if (!block || block.size + line.length > segment) {
      if (block) rotations++;
      block = { lines: [], size: 0 };
      blocks.push(block);
    }
    block.lines.push(line);
    block.size += line.length;
    bytes += line.length;
    while (bytes > capacity) discard();
  }

  return command => {
    const [action, value, after, ...extra] = command.trim().split(/\s+/);
    if (extra.length || (action !== 'page' && after !== undefined)) {
      return error('BAD_ARGUMENT', 'Too many arguments');
    }
    if (action === 'tick') {
      const seconds = Number(value ?? 1);
      if (!Number.isInteger(seconds) || seconds < 1 || seconds > 3600) {
        return error('BAD_ARGUMENT', 'tick accepts 1 to 3600 seconds');
      }
      for (let i = 0; i < seconds; i++) tick();
      return { ok: true, now, generated: last };
    }
    if (action === 'health' && value === undefined) {
      let measured = 0, seq = dropped;
      for (const block of blocks) {
        const size = block.lines.join('').length;
        if (size !== block.size || size > segment) return error('BAD_SEGMENT', 'Segment size mismatch');
        measured += size;
        for (const line of block.lines) {
          const entry = JSON.parse(line);
          if (entry.id !== cursor(++seq) || entry.second <= now - ttl) {
            return error('BAD_RECORD', 'Sequence or retention check failed');
          }
        }
      }
      if (seq !== last || measured !== bytes || bytes > capacity) {
        return error('BAD_TOTAL', 'Log totals mismatch');
      }
      return { ok: true, status: 'healthy', now, ttl, capacity, segment, bytes,
        retained: last - dropped, dropped, rotations, segments: blocks.length };
    }
    if (action !== 'page') return error('BAD_COMMAND', 'Use tick [seconds], page [limit] [cursor], or health');
    const limit = Number(value ?? 10);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      return error('BAD_LIMIT', 'Page size must be 1 to 100');
    }
    let start = dropped;
    if (after !== undefined) {
      start = Number(after.split(':')[1]);
      if (!Number.isSafeInteger(start) || start < 0 || start > last || after !== cursor(start)) {
        return error('BAD_CURSOR', 'Use a cursor from this simulation');
      }
      if (start < dropped) {
        return { ...error('CURSOR_EXPIRED', 'Unread timer records were discarded'), resume: cursor(dropped) };
      }
    }
    const records = [];
    let skip = start - dropped;
    for (const block of blocks) {
      if (skip >= block.lines.length) {
        skip -= block.lines.length;
        continue;
      }
      records.push(...block.lines.slice(skip, skip + limit - records.length).map(line => JSON.parse(line)));
      if (records.length === limit) break;
      skip = 0;
    }
    const end = start + records.length;
    return { ok: true, records, next: cursor(end), hasMore: end < last };
  };
}

if (import.meta.main) {
  try {
    const [ttl, capacity, segment] = process.argv.slice(2).map(Number);
    const execute = simulation({ ttl, capacity, segment });
    for await (const line of createInterface({ input: process.stdin })) {
      console.log(JSON.stringify(execute(line)));
    }
  } catch (err) {
    console.log(JSON.stringify({ ok: false, error: {
      code: err instanceof RangeError ? 'BAD_CONFIG' : 'SIMULATION_FAILED', message: err.message
    } }));
    process.exitCode = 1;
  }
}
