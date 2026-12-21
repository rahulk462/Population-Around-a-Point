import { test } from 'node:test';
import assert from 'node:assert/strict';
import { circlesTest, cityJobs, oneOfficeBlock, subwayReach, sumJobs, WALK_M_PER_MIN, DETOUR } from '../site/js/nyc-jobs.js';

// Three blocks along a line of latitude 40.7, 0.01° of longitude apart.
const jobs = {
  stride: 13, groups: ['a', 'b', 'c', 'd', 'e', 'f', 'g'], earnings: ['low', 'mid', 'high'],
  pts: [
    -74.00, 40.7, 100, 10, 20, 70, 100, 0, 0, 0, 0, 0, 0,
    -73.99, 40.7, 20000, 0, 0, 20000, 0, 0, 0, 0, 0, 19900, 100,
    -73.98, 40.7, 50, 25, 25, 0, 0, 25, 25, 0, 0, 0, 0,
  ],
};

test('sums jobs, earnings and groups of the blocks inside', () => {
  const s = sumJobs(jobs, (x) => x < -73.985);
  assert.equal(s.jobs, 20100);
  assert.deepEqual(s.earn, [10, 20, 20070]);
  assert.deepEqual(s.groups, [100, 0, 0, 0, 0, 19900, 100]);
  assert.equal(s.blocks, 2);
  assert.equal(cityJobs(jobs).jobs, 20150);
});

test('flags a block that looks like one office reporting everyone', () => {
  const b = oneOfficeBlock(sumJobs(jobs, () => true));
  assert.equal(b.jobs, 20000);
  assert.equal(b.group, 5);
  assert.equal(oneOfficeBlock(sumJobs(jobs, (x) => x < -73.995)), null);
});

test('circles test matches distance in metres', () => {
  const kx = 111320 * Math.cos((40.7 * Math.PI) / 180);
  const { inside, box } = circlesTest([{ lat: 40.7, lon: -74, rM: 0.01 * kx + 1 }]);
  assert.ok(inside(-73.99, 40.7));
  assert.ok(!inside(-73.98, 40.7));
  assert.ok(box.w < -74.01 && box.e > -73.99);
});

// A line A - B - C: A to B 120 s, B to C 120 s on route 0; trains every 4 min
// (2 min wait).  Station C also has route 1, reached by a 180 s transfer.
const graph = {
  stations: [['A', -74.0, 40.7], ['B', -73.95, 40.7], ['C', -73.9, 40.7], ['D', -73.9, 40.75]],
  routes: [['1', '#f00'], ['2', '#00f']],
  edges: [[0, 1, 0, 120], [1, 0, 0, 120], [1, 2, 0, 120], [2, 1, 0, 120], [2, 3, 1, 60]],
  waits: [[0, 0, 120], [1, 0, 120], [2, 0, 120], [2, 1, 300], [3, 1, 300]],
  transfers: [[2, 2, 180]],
};

test('subway reach: walk, wait, ride, transfer, then walk again', () => {
  const r = subwayReach(graph, 40.7, -74.0, 10);
  const at = Object.fromEntries(r.stations.map((s) => [s.name, s.min]));
  assert.equal(at.A, 2); // 0 walk + 2 min wait
  assert.equal(at.B, 4);
  assert.equal(at.C, 6);
  // D: at C after 6 min, transfer 3 + wait 5 + ride 1 = 15 > 10 minutes.
  assert.equal(at.D, undefined);
  const mPerSec = WALK_M_PER_MIN / 60 / DETOUR;
  assert.equal(r.circles[0].rM, 600 * mPerSec);
  const c = r.circles.find((x) => x.lon === -73.9);
  assert.ok(Math.abs(c.rM - 240 * mPerSec) < 1e-9);
  assert.equal(subwayReach(graph, 40.7, -74.0, 20).stations.find((s) => s.name === 'D').min, 15);
});

test('subway reach ignores stations too far to walk to', () => {
  const r = subwayReach(graph, 41.5, -74.0, 30);
  assert.equal(r.stations.length, 0);
  assert.equal(r.circles.length, 1);
});
