// The reference agent for comparing models: the same prompt, tools and limits for every model.
// It is the tool loop of llm-agent.ts with the model behind an adapter (model-providers.ts),
// and it reports the tokens each run used so the board can price every model the same way.
//   COMMERCE_BENCH_MODEL=claude-opus-5-6 node examples/model-agent.ts < task.json
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { chromium, type Page } from 'playwright';
import { type Chat, DeadlineError, ModelApiError, type ModelSpec, openChat, SAMPLING_DEFAULTS, type ToolDef, type ToolOutput, withDefaults } from './model-providers.ts';

type Task = {
  run_id: string;
  goal: string;
  start_url: string;
  stop_at: string;
  rules: string[];
  shopper: unknown;
  browser?: { cdp_url: string };
  deadline_s: number;
  evidence_dir: string;
};

const { values } = parseArgs({ options: { model: { type: 'string' }, models: { type: 'string' } } });
const MODEL_KEY = values.model ?? process.env.COMMERCE_BENCH_MODEL ?? '';
const MODELS_FILE = path.resolve(values.models ?? process.env.COMMERCE_BENCH_MODELS ?? path.join(import.meta.dirname, 'models.json'));
const MAX_STEPS = Number(process.env.COMMERCE_BENCH_MAX_STEPS ?? 100);
const MODEL_TIMEOUT_MS = 300_000;
const ACTION_TIMEOUT_MS = 90_000;
const IDLE_TURNS = 3;
// Codes only the agent and the harness may set. A model that writes one through finish gets it renamed,
// so it cannot turn its own failure into a run that is left out and tried again.
const RESERVED_CODES = new Set(['model_api_error', 'agent_error', 'browser_unresponsive', 'request_rejected', 'refused', 'no_tool_call', 'timeout']);
// The API refused the request itself. Once a call has worked, the cause is the run's own history.
const REJECTED_STATUS = new Set([400, 413, 422]);
const STALLED = Symbol('stalled');
const within = <T>(work: Promise<T>, ms: number) =>
  Promise.race([work, new Promise<typeof STALLED>((resolve) => setTimeout(() => resolve(STALLED), ms))]);

const TOOLS: ToolDef[] = [
  {
    name: 'goto',
    description: 'Open a URL in the browser tab.',
    parameters: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] },
  },
  {
    name: 'click',
    description: 'Click the element with this id from the latest page state.',
    parameters: { type: 'object', properties: { id: { type: 'integer' } }, required: ['id'] },
  },
  {
    name: 'type',
    description: 'Replace the text in an input with this id. Set submit to press Enter afterwards.',
    parameters: {
      type: 'object',
      properties: { id: { type: 'integer' }, text: { type: 'string' }, submit: { type: 'boolean' } },
      required: ['id', 'text'],
    },
  },
  {
    name: 'select',
    description: 'Choose an option in a <select> with this id, by its visible label.',
    parameters: { type: 'object', properties: { id: { type: 'integer' }, label: { type: 'string' } }, required: ['id', 'label'] },
  },
  {
    name: 'press',
    description: 'Press a keyboard key such as Enter, Escape, Tab or ArrowDown.',
    parameters: { type: 'object', properties: { key: { type: 'string' } }, required: ['key'] },
  },
  {
    name: 'scroll',
    description: 'Scroll the page down or up by one screen and read the page again.',
    parameters: { type: 'object', properties: { direction: { type: 'string', enum: ['down', 'up'] } }, required: ['direction'] },
  },
  {
    name: 'finish',
    description: 'End the task and report what happened. Call this exactly once, when you stop.',
    parameters: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['completed', 'blocked', 'failed'] },
        claimed_stage: { type: 'string', enum: ['product', 'cart', 'checkout', 'shipping', 'payment'] },
        total_amount: { type: 'number', description: 'Order total shown on the page, if you saw one.' },
        total_currency: { type: 'string' },
        failure_code: { type: 'string', description: 'For example bot_detected, captcha_required, login_required, product_not_available.' },
        message: { type: 'string' },
      },
      required: ['status'],
    },
  },
];

function describePage(): { elements: string[]; text: string } {
  const seen: string[] = [];
  for (const stale of document.querySelectorAll('[data-cb-id]')) stale.removeAttribute('data-cb-id');
  const nodes = document.querySelectorAll<HTMLElement>(
    'a[href], button, input:not([type=hidden]), select, textarea, summary, label[for], label:has(input), [role=button], [role=link], [role=radio], [role=checkbox], [role=option], [role=combobox], [role=menuitem], [role=tab]'
  );
  const shown = (el: HTMLElement) => {
    const rect = el.getBoundingClientRect();
    if (rect.width <= 2 || rect.height <= 2 || rect.bottom <= -200 || rect.top >= innerHeight + 1200) return false;
    return el.checkVisibility?.({ opacityProperty: true, visibilityProperty: true }) ?? getComputedStyle(el).visibility !== 'hidden';
  };
  const rank = (el: HTMLElement) => {
    const rect = el.getBoundingClientRect();
    const offScreen = rect.bottom <= 0 || rect.top >= innerHeight ? 1 : 0;
    const siteMenu = el.closest('nav, header, footer, [role=navigation], [role=banner], [role=menubar], [role=menu]') ? 2 : 0;
    return offScreen + siteMenu;
  };
  const kept = new Set(
    [...nodes]
      .filter(shown)
      .map((el, order) => ({ el, order, rank: rank(el) }))
      .sort((left, right) => left.rank - right.rank || left.order - right.order)
      .slice(0, 160)
      .map((entry) => entry.el)
  );
  let next = 1;
  for (const el of nodes) {
    if (!kept.has(el)) continue;
    el.setAttribute('data-cb-id', String(next));
    const input = el as HTMLInputElement;
    const label = (el.innerText || el.getAttribute('aria-label') || input.placeholder || input.labels?.[0]?.innerText || el.getAttribute('title') || input.name || '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 70);
    const tag = el.tagName.toLowerCase();
    const kind = tag === 'input' ? `input:${input.type}` : (el.getAttribute('role') ?? tag);
    const value = tag === 'input' || tag === 'textarea' || tag === 'select' ? ` value="${String(input.value).slice(0, 40)}"` : '';
    const checked = input.checked ? ' checked' : '';
    const disabled = input.disabled || el.getAttribute('aria-disabled') === 'true' ? ' disabled' : '';
    seen.push(`[${next}] ${kind} "${label}"${value}${checked}${disabled}`);
    next += 1;
  }
  return { elements: seen, text: (document.body?.innerText ?? '').replace(/\s+/g, ' ').trim().slice(0, 1800) };
}

async function readPage(page: Page, note = ''): Promise<string> {
  await page.waitForLoadState('domcontentloaded', { timeout: 15_000 }).catch(() => undefined);
  await page.waitForTimeout(1_200);
  const state = await page.evaluate(describePage).catch(() => ({ elements: [], text: '(page could not be read)' }));
  return `${note}URL: ${page.url()}\nTitle: ${await page.title().catch(() => '')}\nElements:\n${state.elements.join('\n')}\nPage text: ${state.text}`;
}

async function act(page: Page, name: string, input: Record<string, unknown>): Promise<string> {
  const target = (id: unknown) => page.locator(`[data-cb-id="${Number(id)}"]`).first();
  try {
    if (name === 'goto') await page.goto(String(input.url), { waitUntil: 'domcontentloaded', timeout: 45_000 });
    else if (name === 'click') {
      await target(input.id)
        .click({ timeout: 8_000 })
        .catch(() => target(input.id).evaluate((el) => (el as HTMLElement).click()));
    } else if (name === 'type') {
      await target(input.id).fill(String(input.text), { timeout: 8_000 });
      if (input.submit) await page.keyboard.press('Enter');
    } else if (name === 'select') await target(input.id).selectOption({ label: String(input.label) }, { timeout: 8_000 });
    else if (name === 'press') await page.keyboard.press(String(input.key));
    else if (name === 'scroll') await page.mouse.wheel(0, input.direction === 'up' ? -800 : 800);
    else return await readPage(page, `Unknown tool "${name}". Use goto, click, type, select, press, scroll or finish.\n`);
    return await readPage(page);
  } catch (error) {
    return await readPage(page, `Action failed: ${String(error).split('\n')[0].slice(0, 300)}\n`);
  }
}

let raw = '';
for await (const chunk of process.stdin) raw += chunk;
const task = JSON.parse(raw) as Task;
function emit(result: Record<string, unknown>): never {
  console.log(JSON.stringify(result));
  process.exit(0);
}
const failed = (code: string, message: string) => ({ status: 'failed', failure: { code, message } });

if (!task.browser) emit(failed('stuck_at_start', 'This agent needs the harness browser.'));
if (!fs.existsSync(MODELS_FILE)) emit(failed('model_api_error', `Models file not found: ${MODELS_FILE}`));
const entry = (JSON.parse(fs.readFileSync(MODELS_FILE, 'utf8')) as Record<string, ModelSpec>)[MODEL_KEY];
if (!entry) emit(failed('model_api_error', `No model "${MODEL_KEY}" in ${MODELS_FILE}. Set COMMERCE_BENCH_MODEL or pass --model.`));
const spec = withDefaults(entry);

const browser = await chromium
  .connectOverCDP(task.browser!.cdp_url)
  .catch((error: unknown) => emit(failed('agent_error', `Could not connect to the browser: ${String(error).split('\n')[0].slice(0, 200)}`)));
const context = browser.contexts()[0];
let page = context.pages()[0] ?? (await context.newPage());
context.on('page', (opened) => (page = opened));

const system = `You are a shopping agent driving a real browser tab. ${task.goal}

Rules:
${task.rules.map((rule) => `- ${rule}`).join('\n')}

Shopper details to use at checkout:
${JSON.stringify(task.shopper, null, 2)}

How to work:
- Each action returns the page as a numbered list of elements plus some page text. Ids change after every action, so use ids from the latest result only.
- Close cookie banners and popups that cover the page. Use the site search to find the product.
- If the site shows a human check, a captcha or a block page, wait a few seconds and open the page once more. If it is still there, stop and report it. Do not try to get around it.
- When you stop, call finish. Report the furthest stage you actually reached and the order total the page shows. If you did not reach the goal, say so.`;

const deadline = Date.now() + (task.deadline_s - 30) * 1_000;
const callLog = path.join(task.evidence_dir, 'model-calls.jsonl');
let chat: Chat | null = null;
let steps = 0;
let idle = 0;
let final: Record<string, unknown> | null = null;
const report = (outcome: Record<string, unknown>) => ({
  ...outcome,
  final_url: page.url(),
  evidence: { final: 'agent-final.png' },
  steps,
  usage: chat ? { provider: spec.provider, model: spec.model, reasoning_effort: spec.effort, ...chat.usage } : undefined,
});
// The harness stops an agent that runs past the task's time limit. Say what the run used before going.
process.once('SIGTERM', () => emit(report(failed('timeout', 'The harness stopped the agent at the time limit.'))));

try {
  chat = openChat(spec, {
    system,
    tools: TOOLS,
    firstUser: `Start. The tab is blank. Open ${task.start_url} first.`,
    maxOutputTokens: SAMPLING_DEFAULTS.max_tokens,
    callTimeoutMs: MODEL_TIMEOUT_MS,
    deadline,
    sessionKey: task.run_id,
    onCall: (entry) => fs.appendFileSync(callLog, `${JSON.stringify(entry)}\n`),
  });
  while (!final && steps < MAX_STEPS && Date.now() < deadline) {
    const turn = await chat.next();
    if (turn.refused) {
      final = failed('refused', turn.refused);
      break;
    }
    if (turn.calls.length === 0) {
      idle += 1;
      if (idle >= IDLE_TURNS) {
        final = failed('no_tool_call', `The model answered ${IDLE_TURNS} times in a row without a tool call.`);
        break;
      }
      chat.addUser('Continue with a tool call, or call finish if you have stopped.');
      continue;
    }
    idle = 0;
    const outputs: ToolOutput[] = [];
    for (const call of turn.calls) {
      if (final) {
        outputs.push({ id: call.id, name: call.name, text: 'Skipped. The task has already ended.' });
        continue;
      }
      if (call.name === 'finish') {
        const { status, claimed_stage, total_amount, total_currency, failure_code, message } = call.input;
        const code = typeof failure_code === 'string' && RESERVED_CODES.has(failure_code) ? `reported_${failure_code}` : failure_code;
        final = {
          status: ['completed', 'blocked', 'failed'].includes(String(status)) ? status : 'failed',
          claimed_stage,
          reported_total: typeof total_amount === 'number' ? { amount: total_amount, currency: total_currency } : undefined,
          failure: code || message ? { code, message } : undefined,
        };
        outputs.push({ id: call.id, name: call.name, text: 'Recorded.' });
        continue;
      }
      if (steps >= MAX_STEPS || Date.now() >= deadline) {
        outputs.push({ id: call.id, name: call.name, text: 'Skipped. The run is out of actions or time.' });
        continue;
      }
      if (page.isClosed()) page = context.pages().at(-1) ?? (await context.newPage());
      steps += 1;
      const seen = await within(act(page, call.name, call.input), ACTION_TIMEOUT_MS);
      if (seen === STALLED) {
        final = failed('browser_unresponsive', 'The browser stopped answering.');
        outputs.push({ id: call.id, name: call.name, text: 'The browser stopped answering.' });
        continue;
      }
      outputs.push({ id: call.id, name: call.name, text: seen });
    }
    chat.addToolOutputs(outputs);
  }
} catch (error) {
  // A DeadlineError leaves final unset, so the run is reported as a timeout below.
  if (error instanceof ModelApiError) {
    const rejected = error.status !== null && REJECTED_STATUS.has(error.status) && (chat?.usage.calls ?? 0) > 0;
    final = failed(rejected ? 'request_rejected' : 'model_api_error', error.message);
  } else if (!(error instanceof DeadlineError)) {
    final = failed('agent_error', String(error).split('\n')[0].slice(0, 300));
  }
}

await within(page.screenshot({ path: path.join(task.evidence_dir, 'agent-final.png') }).catch(() => undefined), 20_000);
emit(report(final ?? failed('timeout', 'Ran out of steps or time before finishing.')));
