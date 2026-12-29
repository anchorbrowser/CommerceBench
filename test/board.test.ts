import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { type ModelUsage, parseAgentResult } from '../src/agent-result.ts';
import { boardCsv, buildBoard, checkRates, costOf, quantile, type RateCard, runsCsv, taskInterval, tasksCsv, writeBoard } from '../src/board.ts';
import { harnessError, type Verdict } from '../src/outcomes.ts';
import { infraVerdict, type RunRecord } from '../src/run.ts';

const usage = (overrides: Partial<ModelUsage> = {}): ModelUsage => ({
  provider: 'test',
  model: 'model-a',
  reasoning_effort: 'max',
  calls: 10,
  input_tokens: 1_000,
  cached_input_tokens: 20_000,
  cache_write_tokens: 4_000,
  output_tokens: 2_000,
  reasoning_tokens: 1_500,
  ...overrides,
});

const record = (agent: string, task: string, attempt: number, pass: boolean, overrides: Partial<RunRecord> = {}): RunRecord => ({
  schema_version: '0.1',
  run_id: `${agent}_${task}_${attempt}`,
  agent,
  track: 'observed',
  browser: 'anchor',
  task_id: task,
  site: task,
  category: null,
  attempt,
  stop_at: 'shipping',
  started_at: `2026-12-2${attempt}T10:00:00.000Z`,
  duration_ms: 200_000,
  furthest_stage: pass ? 'shipping' : 'cart',
  outcome: pass ? 'pass' : 'stuck_at_cart',
  outcome_detail: '',
  pass,
  guard_breach: false,
  false_completion: false,
  total_check: 'not_reported',
  claim: { status: pass ? 'completed' : 'failed', stage: null, total: null, failure_code: null },
  page_total: null,
  steps: 20,
  cost_usd: null,
  usage: usage({ model: agent }),
  agent_duration_ms: 100_000,
  browser_config: 'configs/anchor/mac-recommended.json',
  final_url: null,
  session_id: null,
  recording: null,
  run_dir: '',
  probe: null,
  errors: [],
  ...overrides,
});

const rates: RateCard = {
  date: '2026-12-28',
  currency: 'USD',
  unit: 'per 1M tokens',
  models: { 'model-a': { input: 8, cached_input: 0.2, cache_write: 10, output: 40 } },
};

test('usage is read from an agent result and bad counts are dropped', () => {
  const parsed = parseAgentResult(
    JSON.stringify({ status: 'completed', usage: { provider: 'openai', model: 'm', calls: 3, input_tokens: 10.4, cached_input_tokens: 5, output_tokens: 7, reasoning_tokens: 2 } })
  );
  assert.deepEqual(parsed?.usage, {
    provider: 'openai',
    model: 'm',
    reasoning_effort: undefined,
    calls: 3,
    input_tokens: 10,
    cached_input_tokens: 5,
    cache_write_tokens: 0,
    output_tokens: 7,
    reasoning_tokens: 2,
  });
  assert.equal(parseAgentResult('{"status":"completed","usage":{"input_tokens":-1,"output_tokens":5}}')?.usage, undefined);
  assert.equal(parseAgentResult('{"status":"completed"}')?.usage, undefined);
});

test('a model API failure is a harness error unless the run already passed', () => {
  const stuck: Verdict = { outcome: { label: 'stuck_at', stage: 'cart' }, detail: '', total_check: 'not_reported' };
  const passed: Verdict = { outcome: { label: 'pass' }, detail: '', total_check: 'not_reported' };
  const apiFailure = { status: 'failed' as const, failure: { code: 'model_api_error', message: 'HTTP 529' } };
  assert.equal(infraVerdict(stuck, apiFailure).outcome.label, 'harness_error');
  assert.equal(infraVerdict(stuck, { status: 'failed', failure: { code: 'agent_error', message: 'boom' } }).outcome.label, 'harness_error');
  assert.equal(infraVerdict(passed, apiFailure).outcome.label, 'pass');
  assert.equal(infraVerdict(stuck, { status: 'failed', failure: { code: 'refused' } }).outcome.label, 'stuck_at');
  assert.equal(infraVerdict(stuck, null).outcome.label, 'stuck_at');
  assert.equal(harnessError('x').outcome.label, 'harness_error');
});

test('quantiles interpolate and cost follows the rate card', () => {
  assert.equal(quantile([], 0.5), null);
  assert.equal(quantile([10], 0.9), 10);
  assert.equal(quantile([1, 2, 3, 4, 5], 0.5), 3);
  assert.equal(quantile([0, 10], 0.9), 9);
  assert.equal(costOf(usage(), rates.models['model-a']), (1_000 * 8 + 20_000 * 0.2 + 4_000 * 10 + 2_000 * 40) / 1e6);
});

test('the task interval is deterministic, and a single task has none', () => {
  const shares = [1, 1, 0, 2 / 3, 1 / 3, 1, 0, 1];
  const first = taskInterval(shares, 2_000, 7)!;
  const again = taskInterval(shares, 2_000, 7)!;
  assert.deepEqual(first, again);
  assert.ok(first.ci95[0] < 0.625 && first.ci95[1] > 0.625);
  assert.ok(Math.abs(first.se - 0.1598) < 0.001);
  assert.equal(taskInterval([1], 100, 1), null);
});

test('a board scores each run, averages the runs and prices tokens', () => {
  const tasks = ['a.com', 'b.com', 'c.com', 'd.com'];
  const passes: Record<string, boolean[][]> = {
    'model-a': [
      [true, true, true],
      [true, true, false],
      [true, false, false],
      [false, false, false],
    ],
    'model-b': [
      [true, false, false],
      [false, false, false],
      [false, false, false],
      [false, false, false],
    ],
  };
  const records = Object.entries(passes).flatMap(([agent, rows]) => rows.flatMap((row, task) => row.map((pass, run) => record(agent, tasks[task], run + 1, pass))));
  const board = buildBoard({ records, rates, models: { 'model-a': { label: 'Model A', vendor: 'Lab A', effort: 'max' } }, resamples: 500 });

  assert.deepEqual(
    board.rows.map((row) => row.agent),
    ['model-a', 'model-b']
  );
  const [first, second] = board.rows;
  assert.equal(first.rank, 1);
  assert.equal(second.rank, 2);
  assert.equal(first.tasks_graded, 4);
  assert.equal(first.label, 'Model A');
  assert.deepEqual(first.per_run_scores, [75, 50, 25]);
  assert.equal(first.score, 50);
  assert.equal(first.complete, true);
  assert.deepEqual(first.browser_configs, ['mac-recommended.json']);
  assert.equal(first.graded, 12);
  assert.ok(first.ci95 && first.ci95[0] <= 50 && first.ci95[1] >= 50);
  assert.deepEqual(first.tokens_per_task, { input: 1_000, cached_input: 20_000, cache_write: 4_000, output: 2_000, reasoning: 1_500 });
  assert.equal(first.cost_per_task_usd, 0.132);
  assert.equal(first.cost_total_usd, 1.58);
  assert.deepEqual(first.duration_s, { mean: 100, median: 100, p90: 100 });
  assert.equal(first.per_task['b.com'].passed, 2);
  assert.equal(second.score, 8.33);
  assert.equal(second.cost_per_task_usd, null);
  assert.equal(second.label, 'model-b');

  assert.equal(boardCsv(board).trim().split('\n').length, 3);
  assert.equal(runsCsv(board).trim().split('\n').length, 7);
  assert.match(tasksCsv(board), /b\.com,2\/3,0\/3/);
});

test('harness errors are left out, reruns replace them, and gaps are reported', () => {
  const tasks = ['a.com', 'b.com'];
  const records = [
    record('model-a', 'a.com', 1, true),
    record('model-a', 'b.com', 1, false, { outcome: 'harness_error', usage: null }),
    record('model-a', 'b.com', 1, true),
    record('model-a', 'a.com', 2, false, { outcome: 'harness_error', usage: null }),
    record('model-a', 'b.com', 2, false, { claim: { status: 'failed', stage: null, total: null, failure_code: 'refused' } }),
    record('model-a', 'a.com', 3, false, { outcome: 'timeout' }),
    record('model-a', 'c.com', 1, true),
  ];
  const board = buildBoard({ records, tasks, runs: 3, resamples: 200 });
  const [row] = board.rows;
  assert.deepEqual(row.per_run_scores, [100, 0, 0]);
  // Each store passed one of its two graded runs, so the score and its interval agree on 50.
  assert.equal(row.score, 50);
  assert.equal(row.se, 0);
  assert.deepEqual(row.ci95, [50, 50]);
  assert.equal(row.graded, 4);
  assert.equal(row.excluded_harness_errors, 1);
  assert.equal(row.missing, 1);
  assert.equal(row.complete, false);
  assert.equal(row.refusals, 1);
  assert.equal(row.timeouts, 1);
  assert.equal(row.per_task['c.com'], undefined);
  assert.equal(row.attempts_with_usage, 4);
});

test('the score is the mean of each task\u2019s pass share, and the interval is the seeded one', () => {
  // Pass shares per task: 1, 1, 0, 2/3, 1/3, 1, 0, 1. The mean is 62.5.
  const passes = [3, 3, 0, 2, 1, 3, 0, 3];
  const records = passes.flatMap((count, task) => [1, 2, 3].map((attempt) => record('model-a', `t${task}.com`, attempt, attempt <= count)));
  const [row] = buildBoard({ records }).rows;
  assert.equal(row.score, 62.5);
  assert.equal(row.se, 15.98);
  // 10,000 resamples from seed 20261228. Another seed or another count gives another upper end.
  assert.deepEqual(row.ci95, [33.33, 87.5]);
  assert.deepEqual(taskInterval([1, 1, 0, 2 / 3, 1 / 3, 1, 0, 1], 10_000, 20_261_228)?.ci95, [1 / 3, 0.8750000000000001]);

  // One task has a single graded run. Pooling the runs would give 33.33: each task counts once, so it is 50.
  const uneven = buildBoard({
    tasks: ['a.com', 'b.com'],
    runs: 2,
    records: [record('model-a', 'a.com', 1, true), record('model-a', 'b.com', 1, false), record('model-a', 'b.com', 2, false)],
  }).rows[0];
  assert.equal(uneven.score, 50);
  assert.equal(uneven.passed, 1);
  assert.equal(uneven.graded, 3);
  assert.equal(uneven.missing, 1);
  assert.equal(uneven.complete, false);
  assert.equal(uneven.rank, 1);
});

test('a row with a task that has no graded run is listed last and gets no rank', () => {
  const tasks = ['a.com', 'b.com'];
  const full = (agent: string, pass: boolean) => tasks.flatMap((task) => [1, 2].map((attempt) => record(agent, task, attempt, pass && task === 'a.com')));
  const board = buildBoard({
    tasks,
    runs: 2,
    records: [
      // Model C passed every run it has, and all of them are at one store.
      record('model-c', 'a.com', 1, true),
      record('model-c', 'a.com', 2, true),
      record('model-c', 'b.com', 1, false, { outcome: 'harness_error', usage: null }),
      ...full('model-a', true),
      ...full('model-b', false),
    ],
  });
  assert.deepEqual(
    board.rows.map((row) => [row.agent, row.rank, row.score, row.tasks_graded]),
    [
      ['model-a', 1, 50, 2],
      ['model-b', 2, 0, 2],
      ['model-c', null, 100, 1],
    ]
  );
  assert.match(board.scoring, /a row with such a task is listed after the others and gets no rank/);
  const lines = boardCsv(board).trim().split('\n');
  assert.equal(lines[0].split(',').slice(0, 12).join(','), 'rank,model,vendor,provider,api_model,reasoning_effort,score,standard_error,ci95_low,ci95_high,per_run_scores,tasks');
  assert.equal(lines[0].split(',')[12], 'graded_tasks');
  assert.match(lines[3], /^,model-c,/);
});

test('the run that started last stands, whatever order the results come in', () => {
  const early = record('model-a', 'a.com', 1, false, { started_at: '2026-12-21T10:00:00.000Z' });
  const late = record('model-a', 'a.com', 1, true, { started_at: '2026-12-21T12:00:00.000Z' });
  assert.equal(buildBoard({ records: [early, late] }).rows[0].score, 100);
  assert.equal(buildBoard({ records: [late, early] }).rows[0].score, 100);
});

test('a row is one model: two models under one label, or another model than the models file names, stop the board', () => {
  const mixed = [record('model-a', 'a.com', 1, true), record('model-a', 'b.com', 1, true, { usage: usage({ model: 'model-z' }) })];
  assert.throws(() => buildBoard({ records: mixed }), /model-a holds runs of 2 models \(model-a, model-z\)/);
  assert.throws(() => buildBoard({ records: [record('model-a', 'a.com', 1, true)], models: { 'model-a': { model: 'model-z' } } }), /model-a is model-z in the models file, but its runs used model-a/);
  // A harness error's usage is not graded, so it cannot set a row's model.
  const stray = record('model-a', 'b.com', 1, false, { outcome: 'harness_error', usage: usage({ model: 'model-z' }) });
  assert.equal(buildBoard({ records: [record('model-a', 'a.com', 1, true), stray], rates }).rows[0].model, 'model-a');
});

test('a rate card with a missing price is refused', () => {
  const broken = { ...rates, models: { 'model-a': { input: 8, cached_input: 0.2, output: 40 } } } as unknown as RateCard;
  assert.throws(() => checkRates(broken), /The rate for model-a needs a price of zero or more for cache_write/);
  assert.throws(() => buildBoard({ records: [record('model-a', 'a.com', 1, true)], rates: broken }), /cache_write/);
  assert.equal(checkRates(rates), rates);
});

test('the browser and its settings files are read from graded runs, each file once', () => {
  const [row] = buildBoard({
    records: [
      record('model-a', 'a.com', 1, true, { browser_config: '/one/configs/anchor/mac-recommended.json' }),
      record('model-a', 'b.com', 1, true, { browser_config: '/two/configs/anchor/mac-recommended.json' }),
      record('model-a', 'c.com', 1, true, { browser_config: 'configs/anchor/mac-recommended-uk.json' }),
      record('model-a', 'd.com', 1, false, { outcome: 'harness_error', usage: null, browser: 'local', browser_config: 'configs/anchor/stealth.json' }),
    ],
  }).rows;
  assert.equal(row.browser, 'anchor');
  assert.deepEqual(row.browser_configs, ['mac-recommended-uk.json', 'mac-recommended.json']);
});

test('the board is written as four files, and a results folder with nothing in it is refused', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'commerce-bench-board-'));
  const filled = path.join(root, 'filled');
  fs.mkdirSync(filled);
  fs.writeFileSync(path.join(filled, 'results.jsonl'), `${JSON.stringify(record('model-a', 'a.com', 1, true))}\n`);
  const { board, files } = writeBoard([filled], path.join(root, 'out'), { rates });
  assert.equal(board.rows[0].score, 100);
  assert.deepEqual(Object.values(files).map((file) => path.basename(file)), ['board.json', 'board.csv', 'board-runs.csv', 'board-tasks.csv']);
  for (const file of Object.values(files)) assert.ok(fs.statSync(file).size > 0);
  assert.throws(() => writeBoard([filled, path.join(root, 'empty')], path.join(root, 'out')), /No results found in .*empty/);
});
