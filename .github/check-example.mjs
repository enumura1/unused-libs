// Fails when the example page no longer gives the results shown in the README.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const report = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const got = report.pages[0].libraries.map((l) => `${/(?:npm|unpkg\.com)\/([^@]+)@/.exec(l.url)[1]}: ${l.verdict}`);
assert.deepEqual(got, [
  'leaflet: used',
  'leaflet.markercluster: review',
  'chart.js: unused',
  'hammerjs: unused',
  'chartjs-plugin-zoom: unused',
]);
