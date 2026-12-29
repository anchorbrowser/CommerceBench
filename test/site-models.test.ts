import assert from 'node:assert/strict';
import { test } from 'node:test';
// @ts-expect-error The site is plain JavaScript and has no type declarations.
import { modelsSection } from '../site/models.mjs';

const helpers = {
  esc: (value: unknown) => String(value).replace(/[&<>"]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char] as string),
  logo: (site: string) => `<img alt="" src="logos/${site}.png">`,
};

const row = (label: string, score: number, cost: number | null, passed: Record<string, number>) => ({
  label,
  vendor: 'Vendor',
  score,
  ci95: [score - 10, score + 10],
  per_run_scores: [score, score],
  complete: true,
  passed: Object.values(passed).reduce((sum, count) => sum + count, 0),
  graded: 4,
  excluded_harness_errors: 0,
  missing: 0,
  cost_per_task_usd: cost,
  duration_s: { mean: 200.4, median: 190, p90: 300 },
  per_task: Object.fromEntries(Object.entries(passed).map(([site, count]) => [site, { graded: 2, passed: count }])),
  first_run_at: '2026-12-29T12:00:00.000Z',
  last_run_at: '2026-12-30T02:00:00.000Z',
  browser_configs: ['mac-recommended-uk.json', 'mac-recommended.json'],
});

const board = (rows: unknown[]) => ({ runs: 2, tasks: ['a.com', 'b.com'], rate_card: { date: '2026-12-28', currency: 'USD', unit: 'per 1M tokens' }, rows });

test('the models section is left out when there is no board row to show', () => {
  assert.equal(modelsSection(null, helpers), '');
  assert.equal(modelsSection(board([]), helpers), '');
});

test('the models section draws every model in the plot, the table and the store grid', () => {
  const html: string = modelsSection(board([row('Model <A>', 75, 0.5, { 'a.com': 2, 'b.com': 1 }), row('Model B', 50, 0.02, { 'a.com': 2, 'b.com': 0 })]), helpers);
  assert.match(html, /<section id="models"/);
  assert.match(html, /Same browser, two models/);
  assert.match(html, /the same Anchor session on Mac hardware: 2 runs per store, 29 December 2026 to 30 December 2026/);
  assert.match(html, /<code>configs\/anchor\/mac-recommended-uk\.json<\/code> and <code>configs\/anchor\/mac-recommended\.json<\/code>/);
  assert.match(html, /differs 25-fold/);
  assert.ok(html.includes('Model &lt;A&gt;') && !html.includes('Model <A>'));
  // One dot per model in each of the two drawings of the plot.
  assert.equal(html.match(/class="point"/g)?.length, 4);
  assert.equal(html.match(/class="m-row" role="row"/g)?.length, 2);
  assert.match(html, /a\.com: 2 of 2 runs passed/);
  assert.match(html, /b\.com: 0 of 2 runs passed/);
  assert.match(html, /list prices read on 28 December 2026/);
  assert.doesNotMatch(html, /undefined|NaN|null/);
});

test('a model without a price still gets its table row, and no plot is drawn for one priced model', () => {
  const unnamed = { ...row('Model B', 50, null, { 'a.com': 1, 'b.com': 0 }), browser_configs: [] };
  const html: string = modelsSection(board([{ ...row('Model A', 75, 0.5, { 'a.com': 2, 'b.com': 1 }), browser_configs: [] }, unnamed]), helpers);
  assert.match(html, /through the same Anchor browser session/);
  assert.doesNotMatch(html, /<svg/);
  assert.equal(html.match(/class="m-row" role="row"/g)?.length, 2);
  assert.match(html, /n\/a/);
  assert.doesNotMatch(html, /undefined|NaN/);
});
