import test from 'node:test';
import assert from 'node:assert/strict';
import { simulation } from './simulation.mjs';

test('timer pages, incremental reads and isolated run IDs', () => {
  const run = simulation();
  const empty = run('page');
  run('tick 10');
  const first = run('page 3 ' + empty.next);
  assert.equal(first.hasMore, true);
  const second = run('page 3 ' + first.next);
  assert.equal(second.hasMore, false);
  const all = [...first.records, ...second.records];
  assert.deepEqual(all.map(r => r.second), [2, 4, 6, 8, 10]);
  assert.equal(new Set(all.map(r => r.id)).size, 5);
  assert.equal(run('page 1 ' + second.next).next, second.next);
  run('tick 2');
  assert.equal(run('page 1 ' + second.next).records[0].second, 12);
  assert.equal(simulation()('page 1 ' + first.next).error.code, 'BAD_CURSOR');
});

test('retention expires at exact boundary even without another record', () => {
  const run = simulation({ ttl: 3 });
  run('tick 5');
  assert.deepEqual(run('page').records.map(r => r.second), [4]);
  assert.equal(run('health').dropped, 1);
});

test('rotation, byte bound, cursor gap and recovery', () => {
  const run = simulation({ segment: 128, capacity: 256 });
  const start = run('page').next;
  run('tick 20');
  const health = run('health');
  assert.equal(health.status, 'healthy');
  assert.ok(health.rotations > 0 && health.bytes <= 256 && health.dropped > 0);
  const gap = run('page 10 ' + start);
  assert.equal(gap.error.code, 'CURSOR_EXPIRED');
  assert.deepEqual(run('page 10 ' + gap.resume), run('page'));
});

test('invalid commands leave the simulated clock unchanged', () => {
  const run = simulation();
  for (const command of ['tick -1', 'page 101', 'page 1 bogus', 'unknown']) {
    assert.ok(run(command).error.code);
  }
  assert.equal(run('health').now, 0);
  assert.throws(() => simulation({ capacity: 64 }), RangeError);
});
