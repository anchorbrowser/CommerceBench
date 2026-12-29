import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { loadAgent, NOT_RUN_REASON } from './agents.ts';
import { type ModelMeta, type RateCard, writeBoard } from './board.ts';
import type { BrowserBackend } from './browser.ts';
import { writeReport } from './report.ts';
import { NOT_RUN_FILE, recordNotRun, runAll } from './run.ts';
import { selftest } from './selftest.ts';
import { loadTasks, type TaskFile } from './tasks.ts';
import { describeError, readJson } from './util.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LABEL = /^[a-z0-9][a-z0-9._@-]{0,63}$/i;

const HELP = `commerce-bench: test a shopping agent on real ecommerce sites. Runs stop before payment.

Usage:
  commerce-bench run --agent <file> [options]    run an agent against task files
  commerce-bench report --in <dir>[,<dir>]       build leaderboard.json and report.html
  commerce-bench board --in <dir>[,<dir>]        compare models: score, tokens, cost and time per task
  commerce-bench selftest                        prove the grader on the local mock shop
  commerce-bench validate [--tasks <dir>]        check task files

Run options:
  --agent <file>       agent file (see agents/ and examples/agents/)
  --tasks <path>       task file or folder. Default: tasks/
  --site <a,b>         only these task ids
  --runs <n>           runs per site. Default: 3
  --out <dir>          results folder. Reuse it to resume. Default: results/<agent>
  --browser <kind>     local (default), cdp, or anchor
  --cdp-url <url>      for --browser cdp. Or set COMMERCE_BENCH_CDP_URL
  --anchor-config <f>  session settings for --browser anchor (see configs/anchor/)
  --anchor-configs <f> a map of session settings per task or region (see configs/boards/)
  --concurrency <n>    runs at the same time. Default: 1
  --deadline <s>       time limit per run in seconds. Default: the task's own, 720
  --headed             show the local browser window
  --label <name>       name this row in the report, for example my-agent@anchor.
                       Use it to compare one agent on two browsers
  --shopper <path>     shopper file to use instead of shoppers/<region>.json, or a folder
                       of <region>.json files for the regions it replaces
  --force              run again even if a result exists

Board options:
  --in <dir>[,<dir>]   results folders, one or more per model
  --out <dir>          where to write board.json and the CSV files. Default: the first --in
  --models <file>      names, vendors and effort per row (see examples/models.json)
  --rates <file>       list prices per 1M tokens (see configs/rates/)
  --tasks <path>       the task set every model is scored on. Default: every task seen
  --runs <n>           runs per task that count. Default: the most seen
`;

type ConfigMap = { default?: string; regions?: Record<string, string>; tasks?: Record<string, string> };

function configResolver(file: string): (task: TaskFile) => string | undefined {
  const map = readJson<ConfigMap>(file);
  const base = path.dirname(file);
  const resolve = (location: string | undefined) => (location ? path.resolve(base, location) : undefined);
  const listed = [map.default, ...Object.values(map.regions ?? {}), ...Object.values(map.tasks ?? {})].map(resolve);
  for (const location of listed) {
    if (location && !fs.existsSync(location)) fail(`--anchor-configs names a file that does not exist: ${location}`);
  }
  return (task) => resolve(map.tasks?.[task.id] ?? map.regions?.[task.region] ?? map.default);
}

function fail(message: string): never {
  console.error(message);
  process.exit(2);
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const { values } = parseArgs({
    args: rest,
    options: {
      agent: { type: 'string' },
      tasks: { type: 'string' },
      site: { type: 'string' },
      runs: { type: 'string' },
      out: { type: 'string' },
      in: { type: 'string' },
      browser: { type: 'string' },
      'cdp-url': { type: 'string' },
      shopper: { type: 'string' },
      label: { type: 'string' },
      'anchor-config': { type: 'string' },
      'anchor-configs': { type: 'string' },
      concurrency: { type: 'string' },
      deadline: { type: 'string' },
      models: { type: 'string' },
      rates: { type: 'string' },
      headed: { type: 'boolean' },
      force: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
    strict: true,
  });

  if (!command || command === 'help' || values.help) {
    console.log(HELP);
    return;
  }

  if (command === 'validate') {
    const tasks = loadTasks(values.tasks ?? path.join(ROOT, 'tasks'));
    const drafts = tasks.filter((task) => task.status !== 'verified').length;
    console.log(`${tasks.length} task files are valid. ${drafts} are still marked draft.`);
    return;
  }

  if (command === 'selftest') {
    const ok = await selftest({ root: ROOT, outDir: values.out, headed: values.headed });
    process.exit(ok ? 0 : 1);
  }

  if (command === 'report') {
    if (!values.in) fail('report needs --in <results dir>');
    const inputs = values.in.split(',').map((dir) => path.resolve(dir.trim()));
    const report = writeReport(inputs, path.resolve(values.out ?? inputs[0]));
    console.log(`Wrote ${report.leaderboard}\nWrote ${report.html}`);
    return;
  }

  if (command === 'board') {
    if (!values.in) fail('board needs --in <results dir>');
    const inputs = values.in.split(',').map((dir) => path.resolve(dir.trim()));
    const runs = values.runs === undefined ? undefined : Number(values.runs);
    if (runs !== undefined && (!Number.isInteger(runs) || runs < 1)) fail('--runs must be a positive integer');
    const { board, files } = writeBoard(inputs, path.resolve(values.out ?? inputs[0]), {
      tasks: values.tasks ? loadTasks(values.tasks).map((task) => task.id) : undefined,
      runs,
      models: values.models ? readJson<Record<string, ModelMeta>>(path.resolve(values.models)) : undefined,
      rates: values.rates ? readJson<RateCard>(path.resolve(values.rates)) : undefined,
    });
    for (const row of board.rows) {
      const interval = row.ci95 ? ` (95% ${row.ci95[0]} to ${row.ci95[1]})` : '';
      const cost = row.cost_per_task_usd === null ? 'no cost' : `$${row.cost_per_task_usd}/task`;
      const time = row.duration_s ? `${row.duration_s.mean}s/task` : 'no time';
      const unscored = row.tasks - row.tasks_graded;
      const gaps = row.complete ? '' : `, incomplete: ${row.excluded_harness_errors} harness errors, ${row.missing} missing${unscored ? `, ${unscored} tasks with no graded run` : ''}`;
      console.log(`${row.rank ?? '-'}. ${row.label}: ${row.score ?? 'no score'}${interval}, ${cost}, ${time}${gaps}`);
    }
    console.log(`\nWrote ${Object.values(files).join('\nWrote ')}`);
    return;
  }

  if (command === 'run') {
    if (!values.agent) fail('run needs --agent <file>');
    const agent = loadAgent(values.agent, ROOT);
    if (values.label) {
      if (!LABEL.test(values.label)) fail('--label must be a short name made of letters, digits, ".", "_", "-" or "@"');
      agent.name = values.label;
    }
    const anchorConfigArg = values['anchor-config'] ?? process.env.COMMERCE_BENCH_ANCHOR_SESSION;
    const anchorConfig = anchorConfigArg ? path.resolve(anchorConfigArg) : undefined;
    if (anchorConfig && !fs.existsSync(anchorConfig)) fail(`--anchor-config file not found: ${anchorConfig}`);
    const configMap = values['anchor-configs'] ? path.resolve(values['anchor-configs']) : undefined;
    if (configMap && !fs.existsSync(configMap)) fail(`--anchor-configs file not found: ${configMap}`);
    const concurrency = Number(values.concurrency ?? 1);
    if (!Number.isInteger(concurrency) || concurrency < 1) fail('--concurrency must be a positive integer');
    const deadlineS = values.deadline === undefined ? undefined : Number(values.deadline);
    if (deadlineS !== undefined && (!Number.isFinite(deadlineS) || deadlineS < 60)) fail('--deadline must be at least 60 seconds');
    const wanted = values.site?.split(',').map((id) => id.trim());
    const tasks = loadTasks(values.tasks ?? path.join(ROOT, 'tasks')).filter((task) => !wanted || wanted.includes(task.id));
    if (tasks.length === 0) fail('No task files matched.');
    const outDir = path.resolve(values.out ?? path.join(ROOT, 'results', agent.name));
    if (agent.status) {
      const entry = recordNotRun(outDir, agent, tasks.length);
      const note = entry.note ? ` (${entry.note})` : '';
      console.log(`Skipped ${agent.name} (${agent.track}): ${NOT_RUN_REASON[entry.status]}${note}. Nothing ran. Noted in ${path.join(outDir, NOT_RUN_FILE)}`);
      const report = writeReport([outDir], outDir);
      console.log(`\nWrote ${report.leaderboard}\nWrote ${report.html}`);
      return;
    }
    const runs = Number(values.runs ?? 3);
    if (!Number.isInteger(runs) || runs < 1) fail('--runs must be a positive integer');
    const backend = (values.browser ?? 'local') as BrowserBackend;
    if (!['local', 'cdp', 'anchor'].includes(backend)) fail('--browser must be local, cdp or anchor');
    if (concurrency > 1 && (backend === 'cdp' || agent.adapter === 'manual')) fail('--concurrency above 1 needs a browser of its own for every run: use --browser local or anchor, and an agent that is not manual');
    if (backend === 'cdp' && runs * tasks.length > 1) {
      console.log('Note: every run reuses the one browser behind --cdp-url. Clear its state between runs yourself.');
    }
    console.log(`${agent.name} (${agent.track}) on ${tasks.length} sites, ${runs} runs each. Results in ${outDir}`);
    await runAll({
      root: ROOT,
      outDir,
      agent,
      tasks,
      runs,
      browser: {
        backend,
        headed: values.headed,
        cdpUrl: values['cdp-url'] ?? process.env.COMMERCE_BENCH_CDP_URL,
        anchorConfig,
        anchorDomain: process.env.COMMERCE_BENCH_ANCHOR_DOMAIN !== 'off',
        recordings: process.env.COMMERCE_BENCH_RECORDINGS !== 'off',
      },
      shopperFile: values.shopper,
      force: values.force,
      concurrency,
      deadlineS,
      configFor: configMap ? configResolver(configMap) : undefined,
      onRecord: (record, index, total) =>
        console.log(
          `[${index}/${total}] ${record.task_id} run ${record.attempt}: ${record.outcome} (furthest: ${record.furthest_stage ?? 'none'}, ${(record.duration_ms / 1_000).toFixed(0)}s)`
        ),
    });
    const report = writeReport([outDir], outDir);
    console.log(`\nWrote ${report.leaderboard}\nWrote ${report.html}`);
    return;
  }

  fail(`Unknown command "${command}".\n\n${HELP}`);
}

main().catch((error) => {
  console.error(describeError(error));
  process.exit(1);
});
