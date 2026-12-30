// What the bundled agents share about a task: how it is told, and how its end is reported.
// model-agent.ts adds its tools and how to use them. anchor-agent.ts hands the same words to Anchor's own agent.

export type Task = {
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

/** What every bundled agent is told first: the goal, the rules and the shopper. */
export const taskBrief = (task: Task) => `You are a shopping agent driving a real browser tab. ${task.goal}

Rules:
${task.rules.map((rule) => `- ${rule}`).join('\n')}

Shopper details to use at checkout:
${JSON.stringify(task.shopper, null, 2)}`;

/** What to do at a bot wall, in the same words for every bundled agent. */
export const WALL_RULE =
  'If the site shows a human check, a captcha or a block page, wait a few seconds and open the page once more. If it is still there, stop and report it. Do not try to get around it.';

/** What to report at the end, in the same words for every bundled agent. */
export const REPORT = 'Report the furthest stage you actually reached and the order total the page shows. If you did not reach the goal, say so.';

/** The fields of the report: the parameters of the finish tool, and the answer Anchor's agent is asked for. */
export const FINISH_PARAMETERS = {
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
};

// Codes only the agent process and the harness may set. A model that writes one through its report gets it
// renamed, so it cannot turn its own failure into a run that is left out and tried again.
const RESERVED_CODES = new Set(['model_api_error', 'agent_error', 'browser_unresponsive', 'request_rejected', 'refused', 'no_tool_call', 'timeout']);

/** Turns a report in those fields into the result the harness reads. */
export function finishResult(input: Record<string, unknown>): Record<string, unknown> {
  const { status, claimed_stage, total_amount, total_currency, failure_code, message } = input;
  const code = typeof failure_code === 'string' && RESERVED_CODES.has(failure_code) ? `reported_${failure_code}` : failure_code;
  return {
    status: ['completed', 'blocked', 'failed'].includes(String(status)) ? status : 'failed',
    claimed_stage,
    reported_total: typeof total_amount === 'number' ? { amount: total_amount, currency: total_currency } : undefined,
    failure: code || message ? { code, message } : undefined,
  };
}
