// Unit tests for the chart spec -> ECharts option builder (task 1086). No browser, no network. Run: node test/chartActions.test.mjs
import assert from 'node:assert/strict';
import { chartActionsCode } from '../src/renderers/wrapHtml/chartActions.js';

// Evaluate the page snippet with just enough of window/document to define window.wfChartOption.
const win = { addEventListener() {} };
const doc = { createElement: () => ({}), head: { appendChild() {} }, addEventListener() {}, querySelectorAll: () => [] };
new Function('window', 'document', chartActionsCode)(win, doc);
const build = win.wfChartOption;

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log('ok', name); };

const long = [
  { week: '2026-12-01', account: 'A', events: 3 },
  { week: '2026-12-01', account: 'B', events: 2 },
  { week: '2026-12-08', account: 'A', events: '5' },
];

test('long rows pivot into one series per series_by value, missing points are 0', () => {
  const o = build({ type: 'bar', rows: long, x: 'week', y: 'events', series_by: 'account', stack: true });
  assert.deepEqual(o.xAxis.data, ['2026-12-01', '2026-12-08']);
  assert.deepEqual(o.series.map((s) => s.name), ['A', 'B']);
  assert.deepEqual(o.series[0].data, [3, 5]);
  assert.deepEqual(o.series[1].data, [2, 0]);
  assert.equal(o.series[0].stack, 'total');
  assert.ok(o.legend, 'more than one series shows a legend');
});

test('wide rows: one series per y column', () => {
  const o = build({ type: 'line', rows: [{ m: 'Jan', a: 1, b: 2 }, { m: 'Feb', a: 3, b: 4 }], x: 'm', y: ['a', 'b'] });
  assert.equal(o.series[1].type, 'line');
  assert.deepEqual(o.series[1].data, [2, 4]);
});

test('hbar puts categories on the y axis, top first', () => {
  const o = build({ type: 'hbar', rows: [{ p: 'page_id', n: 9 }, { p: 'mode', n: 4 }], x: 'p', y: 'n' });
  assert.deepEqual(o.yAxis.data, ['page_id', 'mode']);
  assert.equal(o.yAxis.inverse, true);
  assert.equal(o.xAxis.type, 'value');
  assert.equal(o.legend, undefined, 'one series, no legend');
});

test('pie uses name/value pairs', () => {
  const o = build({ type: 'pie', rows: [{ k: 'x', v: 1 }], x: 'k', y: 'v' });
  assert.deepEqual(o.series[0].data, [{ name: 'x', value: 1 }]);
});

test('option merges over the built option; with no rows it is used as is', () => {
  const o = build({ rows: long, x: 'week', y: 'events', option: { grid: { left: 99 }, color: ['#000'] } });
  assert.equal(o.grid.left, 99);
  assert.equal(o.grid.containLabel, true, 'merge keeps the other grid keys');
  assert.deepEqual(o.color, ['#000']);
  const raw = { series: [{ type: 'gauge' }] };
  assert.equal(build({ option: raw }), raw);
});

console.log(passed + ' passed');
