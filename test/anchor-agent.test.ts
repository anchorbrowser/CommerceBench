import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { type AnchorModel, readAnswer, sessionIdOf, taskRequest } from '../examples/anchor-task.ts';
import { FINISH_PARAMETERS, finishResult, REPORT, type Task, taskBrief, WALL_RULE } from '../examples/task-brief.ts';
import { parseAgentResult } from '../src/agent-result.ts';

const repo = path.join(import.meta.dirname, '..');
const KEY = 'test-anchor-key';
const task = (evidenceDir = '/tmp', cdpUrl = 'wss://connect.example/?sessionId=session-1&rt=once'): Task => ({
  run_id: 'anchor-test_ikea.com_1',
  goal: 'On ikea.com, find FRAKTA carrier bag (Large, blue), quantity 1, add it to the cart and go to guest checkout.',
  start_url: 'https://www.ikea.com/us/en/',
  stop_at: 'shipping',
  rules: ['Check out as a guest.', 'Never enter payment card details and never place an order.'],
  shopper: { first_name: 'Alex', last_name: 'Taylor', email: 'alex.taylor@example.com' },
  browser: { cdp_url: cdpUrl },
  deadline_s: 120,
  evidence_dir: evidenceDir,
});
const finished = { status: 'completed', claimed_stage: 'shipping', total_amount: 3.26, total_currency: 'USD', failure_code: '', message: 'Stopped at delivery options.' };
const completed = (result: Record<string, unknown>) => ({ status: 'COMPLETED', sessionId: 'session-1', result });
const ran = {
  usage: { inputTokens: 412_300, outputTokens: 5_120 },
  agents: [{ agent: 'browser-use', provider: 'openai', model: 'gpt-6.3-astra' }],
  steps: 37,
};
const code = (result: Record<string, unknown>) => (result.failure as { code?: string } | undefined)?.code;

test('the session is read from the browser address, and only an Anchor address has one', () => {
  assert.equal(sessionIdOf('wss://connect.anchorbrowser.io/?sessionId=abc-123&rt=xyz'), 'abc-123');
  assert.equal(sessionIdOf('ws://127.0.0.1:53211/devtools/browser/0f1e'), null);
  assert.equal(sessionIdOf(undefined), null);
  assert.equal(sessionIdOf('not an address'), null);
});

test('the request carries the task as every agent gets it, the fields of the finish tool, and the model', () => {
  const entry: AnchorModel = { label: 'GPT-6.3 Astra', vendor: 'OpenAI', provider: 'openai', model: 'gpt-6.3-astra' };
  const body = taskRequest(task(), entry, 90);
  // The goal, the rules, the shopper, what to do at a bot wall and what to report are the words the model agent
  // gets. How to drive the page is left to the agent.
  assert.ok(body.prompt.startsWith(taskBrief(task())));
  assert.ok(body.prompt.includes(WALL_RULE) && body.prompt.endsWith(REPORT));
  assert.doesNotMatch(body.prompt, /numbered list of elements|call finish/);
  assert.equal(body.url, 'https://www.ikea.com/us/en/');
  assert.equal(body.max_steps, 90);
  assert.equal(body.async, true);
  assert.deepEqual(Object.keys(body.output_schema.properties), Object.keys(FINISH_PARAMETERS.properties));
  // Anchor's agent fills every field, so it can say that it reached no stage. The finish tool leaves the field out.
  assert.deepEqual(body.output_schema.properties.claimed_stage.enum, ['none', ...FINISH_PARAMETERS.properties.claimed_stage.enum]);
  assert.ok(!FINISH_PARAMETERS.properties.claimed_stage.enum.includes('none'));
  assert.deepEqual([body.provider, body.model, 'agent' in body], ['openai', 'gpt-6.3-astra', false]);
  // The names shown on the board stay out of the request, and an empty entry leaves every choice to Anchor.
  assert.ok(!('label' in body) && !('vendor' in body));
  const plain = taskRequest(task(), {}, 100);
  assert.ok(!('agent' in plain) && !('provider' in plain) && !('model' in plain));
  assert.equal(taskRequest(task(), { agent: 'openai-cua' }, 100).agent, 'openai-cua');
});

test('an answer in the requested format becomes the result the harness reads, with what the run used', () => {
  const parsed = parseAgentResult(JSON.stringify(readAnswer(completed({ status: 'success', result: JSON.stringify(finished), ...ran }))));
  assert.equal(parsed?.status, 'completed');
  assert.equal(parsed?.claimed_stage, 'shipping');
  assert.deepEqual(parsed?.reported_total, { amount: 3.26, currency: 'USD' });
  assert.equal(parsed?.steps, 37);
  assert.deepEqual(parsed?.usage, {
    provider: 'openai',
    model: 'gpt-6.3-astra',
    reasoning_effort: undefined,
    calls: 0,
    input_tokens: 412_300,
    cached_input_tokens: 0,
    cache_write_tokens: 0,
    output_tokens: 5_120,
    reasoning_tokens: undefined,
  });
  // The answer may come as an object, or as text with the JSON inside it.
  assert.equal(readAnswer(completed({ status: 'success', result: finished })).claimed_stage, 'shipping');
  assert.equal(readAnswer(completed({ status: 'partial', result: `Here is the answer: ${JSON.stringify(finished)}` })).status, 'completed');
  // Empty fields mean nothing to report. A total of 0 sent on as a total would be graded as a wrong total.
  const blocked = readAnswer(
    completed({ status: 'success', result: JSON.stringify({ ...finished, status: 'blocked', claimed_stage: 'none', total_amount: 0, total_currency: '', failure_code: 'bot_detected' }), ...ran })
  );
  assert.equal(blocked.status, 'blocked');
  assert.equal(blocked.claimed_stage, undefined);
  assert.equal(blocked.reported_total, undefined);
  assert.equal(code(blocked), 'bot_detected');
  const quiet = readAnswer(completed({ status: 'success', result: JSON.stringify({ ...finished, total_amount: 0, message: '' }), ...ran }));
  assert.equal(quiet.failure, undefined);
  assert.equal(quiet.reported_total, undefined);
});

test('a task that never ran is the setup failing, and one that ran and stopped is the agent failing', () => {
  // No step was taken: a model Anchor does not have, or an agent the account may not use.
  const unknown = readAnswer(completed({ status: 'error', result: "Model 'nope' is not available.", error: "Model 'nope' is not available." }));
  assert.equal(unknown.status, 'failed');
  assert.equal(code(unknown), 'agent_error');
  assert.equal((unknown.failure as { message: string }).message, "Model 'nope' is not available.");
  assert.equal(code(readAnswer({ status: 'FAILED', error: 'Workflow execution failed' })), 'agent_error');
  // Steps were taken, so the run is graded.
  assert.equal(code(readAnswer(completed({ status: 'error', error: 'The page crashed', ...ran }))), 'agent_stopped');
  assert.equal(code(readAnswer({ status: 'FAILED', error: 'Maximum number of steps exceeded' })), 'out_of_steps');
  const prose = readAnswer(completed({ status: 'success', result: 'I checked out.', ...ran }));
  assert.equal(code(prose), 'no_answer');
  assert.equal(prose.steps, 37);
  // An agent that reports its own failure in the requested format is marked as an error by Anchor, with the
  // answer in both fields. That is the agent's report, with its own reason, and not a broken task.
  const gaveUp = JSON.stringify({ ...finished, status: 'failed', claimed_stage: 'cart', total_amount: 0, failure_code: 'login_required', message: 'The store wants an account.' });
  const reported = readAnswer(completed({ status: 'error', result: gaveUp, error: gaveUp, ...ran }));
  assert.equal(reported.status, 'failed');
  assert.equal(reported.claimed_stage, 'cart');
  assert.equal(code(reported), 'login_required');
  assert.equal(reported.steps, 37);
  // JSON that is not an answer, such as a bare list or an object without a status, is not taken for one.
  assert.equal(code(readAnswer(completed({ status: 'success', result: '{"note": "done"}', ...ran }))), 'no_answer');
  assert.equal(code(readAnswer(completed({ status: 'error', error: '["x"]' }))), 'agent_error');
  // A model cannot have its own failure left out of the score by naming a code that only the agent process sets.
  const sly = readAnswer(completed({ status: 'success', result: JSON.stringify({ ...finished, status: 'failed', failure_code: 'agent_error' }), ...ran }));
  assert.equal(code(sly), 'reported_agent_error');
});

test('a report in the fields of the finish tool becomes the result the harness reads, for every bundled agent', () => {
  assert.deepEqual(finishResult({ status: 'completed', claimed_stage: 'shipping', total_amount: 3.26, total_currency: 'USD', message: 'Stopped at delivery.' }), {
    status: 'completed',
    claimed_stage: 'shipping',
    reported_total: { amount: 3.26, currency: 'USD' },
    failure: { code: undefined, message: 'Stopped at delivery.' },
  });
  // A report with no reason has no failure, and a status outside the three is a failure.
  assert.deepEqual(finishResult({ status: 'finished' }), { status: 'failed', claimed_stage: undefined, reported_total: undefined, failure: undefined });
  // A model cannot name a code that only the agent process and the harness set.
  for (const reserved of ['model_api_error', 'agent_error', 'browser_unresponsive', 'request_rejected', 'refused', 'no_tool_call', 'timeout']) {
    assert.equal(code(finishResult({ status: 'failed', failure_code: reserved })), `reported_${reserved}`);
  }
  assert.equal(code(finishResult({ status: 'blocked', failure_code: 'bot_detected' })), 'bot_detected');
});

type Call = { method: string; url: string; key: string | undefined; body: Record<string, unknown> | null };
// A stand-in for the two API calls the agent makes, so the script runs end to end without a network.
async function withApi(
  answers: { start?: { status: number; body: unknown }; statuses: unknown[]; exitReason?: string | null },
  run: (api: string, calls: Call[]) => Promise<void>
) {
  const calls: Call[] = [];
  let polls = 0;
  const server = http.createServer((request, response) => {
    let text = '';
    request.on('data', (chunk) => (text += chunk));
    request.on('end', () => {
      calls.push({ method: request.method ?? '', url: request.url ?? '', key: request.headers['anchor-api-key'] as string | undefined, body: text ? JSON.parse(text) : null });
      const started = answers.start ?? { status: 200, body: { data: { status: 'running', workflow_id: 'flow-1' } } };
      const send = (status: number, body: unknown) => {
        response.writeHead(status, { 'content-type': 'application/json' });
        response.end(JSON.stringify(body));
      };
      if (request.method === 'POST') return send(started.status, started.body);
      // The session's own answer holds the account's key, as the real one does.
      if (request.url?.startsWith('/v1/sessions/')) return send(200, { data: { exit_reason: answers.exitReason ?? null, api_key: KEY } });
      const next = answers.statuses[Math.min(polls, answers.statuses.length - 1)];
      polls += 1;
      return send(200, { data: next });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await run(`http://127.0.0.1:${port}`, calls);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

// Runs the agent script the way the harness does: the task on stdin, the result as the last JSON on stdout.
function runAgent(input: Task, env: Record<string, string>, args: string[] = []): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(repo, 'examples/anchor-agent.ts'), ...args], {
      cwd: repo,
      env: { PATH: process.env.PATH ?? '', COMMERCE_BENCH_ANCHOR_POLL_MS: '20', ...env },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.on('error', reject);
    child.on('close', () => resolve({ stdout, stderr }));
    child.stdin.end(JSON.stringify(input));
  });
}

test('the agent hands the task to the session the harness opened and returns what Anchor answered', async () => {
  const evidence = fs.mkdtempSync(path.join(os.tmpdir(), 'commerce-bench-anchor-'));
  try {
    await withApi(
      { statuses: [{ status: 'RUNNING', sessionId: 'session-1' }, completed({ status: 'success', result: JSON.stringify(finished), ...ran })] },
      async (api, calls) => {
        const { stdout, stderr } = await runAgent(task(evidence), {
          COMMERCE_BENCH_ANCHOR_API: api,
          ANCHORBROWSER_API_KEY: KEY,
          COMMERCE_BENCH_MODEL: 'anchor-gpt-6.3-astra',
          COMMERCE_BENCH_MAX_STEPS: '80',
        });
        const result = parseAgentResult(stdout);
        assert.equal(result?.status, 'completed', stderr);
        assert.equal(result?.claimed_stage, 'shipping');
        assert.equal(result?.steps, 37);
        assert.equal(result?.usage?.input_tokens, 412_300);
        // One start call in the harness's session, with the key in a header, then status calls until it ended.
        const [start, ...polls] = calls;
        assert.equal(start.method, 'POST');
        assert.equal(start.url, '/v1/tools/perform-web-task?sessionId=session-1');
        assert.equal(start.key, KEY);
        assert.equal(start.body?.model, 'gpt-6.3-astra');
        assert.equal(start.body?.provider, 'openai');
        assert.equal(start.body?.max_steps, 80);
        assert.equal(start.body?.async, true);
        assert.equal(polls.length, 2);
        assert.ok(polls.every((poll) => poll.method === 'GET' && poll.url === '/v1/tools/perform-web-task/flow-1/status'));
        // The answer is kept beside the run's other evidence, without the session, and the key is nowhere.
        const kept = fs.readFileSync(path.join(evidence, 'anchor-answer.json'), 'utf8');
        assert.equal(JSON.parse(kept).result.steps, 37);
        assert.doesNotMatch(kept + stdout + stderr, /session-1|test-anchor-key/);
      }
    );
  } finally {
    fs.rmSync(evidence, { recursive: true, force: true });
  }
});

test('a task Anchor does not start, and a run outside an Anchor session, are reported as the setup failing', async () => {
  const failure = (stdout: string) => parseAgentResult(stdout)?.failure ?? {};
  await withApi({ start: { status: 400, body: { error: 'This agent is not enabled for this team' } }, statuses: [] }, async (api, calls) => {
    const { stdout } = await runAgent(task(), { COMMERCE_BENCH_ANCHOR_API: api, ANCHORBROWSER_API_KEY: KEY });
    assert.equal(failure(stdout).code, 'agent_error');
    assert.match(failure(stdout).message ?? '', /HTTP 400.*This agent is not enabled for this team/);
    // With no model chosen the request leaves the agent and the model to Anchor.
    assert.ok(!('model' in (calls[0].body ?? {})) && !('agent' in (calls[0].body ?? {})));
    assert.equal(calls.length, 1);
  });
  await withApi({ statuses: [] }, async (api, calls) => {
    // A local browser has no Anchor session to run in, and without a key nothing is sent.
    const local = await runAgent(task('/tmp', 'ws://127.0.0.1:53211/devtools/browser/0f1e'), { COMMERCE_BENCH_ANCHOR_API: api, ANCHORBROWSER_API_KEY: KEY });
    assert.equal(failure(local.stdout).code, 'agent_error');
    assert.match(failure(local.stdout).message ?? '', /--browser anchor/);
    const keyless = await runAgent(task(), { COMMERCE_BENCH_ANCHOR_API: api });
    assert.match(failure(keyless.stdout).message ?? '', /ANCHORBROWSER_API_KEY is not set/);
    // --model picks the entry as COMMERCE_BENCH_MODEL does, and a name the file does not have stops the run.
    const unlisted = await runAgent(task(), { COMMERCE_BENCH_ANCHOR_API: api, ANCHORBROWSER_API_KEY: KEY }, ['--model', 'no-such-entry']);
    assert.match(failure(unlisted.stdout).message ?? '', /No model "no-such-entry" in .*anchor-models\.json/);
    assert.equal(calls.length, 0);
  });
});

test('a run whose session ended on its credit or time limit is graded, and any other lost session is run again', async () => {
  const lost = 'The session ended while the agent was running';
  const ended = completed({ status: 'error', result: lost, error: lost });
  const env = (api: string) => ({ COMMERCE_BENCH_ANCHOR_API: api, ANCHORBROWSER_API_KEY: KEY });
  for (const [exitReason, expected] of [
    ['credit_limit', 'out_of_credit'],
    ['max_duration', 'timeout'],
    ['chrome_exited', 'agent_error'],
    [null, 'agent_error'],
  ] as const) {
    await withApi({ statuses: [ended], exitReason }, async (api, calls) => {
      const { stdout, stderr } = await runAgent(task(), env(api));
      assert.equal(parseAgentResult(stdout)?.failure?.code, expected, stderr);
      // The session is asked once why it ended, and what it answered stays out of the result and the log.
      assert.equal(calls.filter((call) => call.url === '/v1/sessions/session-1').length, 1);
      assert.doesNotMatch(stdout + stderr, /test-anchor-key|api_key/);
    });
  }
  // A task that answered is not looked up, whatever its session did afterwards.
  await withApi(
    { statuses: [completed({ status: 'success', result: JSON.stringify(finished), ...ran })], exitReason: 'credit_limit' },
    async (api, calls) => {
      const { stdout } = await runAgent(task(), env(api));
      assert.equal(parseAgentResult(stdout)?.status, 'completed');
      assert.ok(calls.every((call) => !call.url.startsWith('/v1/sessions/')));
    }
  );
  // The reason only decides a task that left no answer: a report in the format stands as the agent wrote it.
  assert.equal(readAnswer(completed({ status: 'success', result: JSON.stringify(finished), ...ran }), 'credit_limit').status, 'completed');
  assert.equal((readAnswer(ended, 'credit_limit').failure as { code: string }).code, 'out_of_credit');
  assert.equal((readAnswer({ status: 'FAILED', error: 'Workflow execution failed' }, 'max_duration').failure as { code: string }).code, 'timeout');
});

test('every entry of the Anchor models file names a model, and the agent file runs the agent script', () => {
  const models = JSON.parse(fs.readFileSync(path.join(repo, 'examples/anchor-models.json'), 'utf8')) as Record<string, AnchorModel>;
  assert.ok(Object.keys(models).length > 0);
  for (const [key, entry] of Object.entries(models)) {
    // The key is the --label of the run, so it must be a name the CLI accepts and say which agent ran.
    assert.match(key, /^anchor-[a-z0-9][a-z0-9._-]*$/);
    assert.ok(entry.label && entry.vendor && entry.provider && entry.model, `${key} needs label, vendor, provider, model`);
  }
  const spec = JSON.parse(fs.readFileSync(path.join(repo, 'examples/agents/anchor.json'), 'utf8'));
  assert.equal(spec.adapter, 'command');
  assert.equal(spec.track, 'observed');
  assert.ok(fs.existsSync(path.join(repo, String(spec.command).split(' ').at(-1) ?? '')));
});
