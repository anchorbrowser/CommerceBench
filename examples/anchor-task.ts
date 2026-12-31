// What anchor-agent.ts sends to Anchor's perform-web-task and how it reads the answer. Kept apart from the
// script, so it can be tested without a browser or a network.
import { FINISH_PARAMETERS, finishResult, REPORT, type Task, taskBrief, WALL_RULE } from './task-brief.ts';

/** An entry of examples/anchor-models.json. Anchor picks whatever an entry leaves out. */
export type AnchorModel = {
  label?: string;
  vendor?: string;
  /** Which of Anchor's agents runs the task. Left out, Anchor uses its default, the Anchor Agent. */
  agent?: string;
  provider?: string;
  model?: string;
};

const OUT_OF_STEPS = /max(imum)?( number of)? steps/i;
// A session that ends on one of its own limits under the agent is a run that used up what it was given.
const SESSION_LIMITS: Record<string, { code: string; message: string }> = {
  credit_limit: { code: 'out_of_credit', message: 'The session reached its credit limit while the agent was working.' },
  max_duration: { code: 'timeout', message: 'The session reached its time limit while the agent was working.' },
};
// Anchor's agent fills every field of the format it is asked for, so the format needs a way to say that no stage
// was reached. The finish tool of the model agent leaves the field out instead.
const ANSWER = {
  ...FINISH_PARAMETERS,
  properties: {
    ...FINISH_PARAMETERS.properties,
    claimed_stage: { type: 'string', enum: ['none', ...FINISH_PARAMETERS.properties.claimed_stage.enum], description: 'The furthest stage you reached, or none.' },
    total_amount: { type: 'number', description: 'Order total shown on the page, or 0 if you saw none.' },
  },
};
const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
const asText = (value: unknown) => (typeof value === 'string' ? value : undefined);
const asCount = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.round(value) : undefined);
const failed = (code: string, message: string) => ({ status: 'failed', failure: { code, message: message.slice(0, 500) } });

/** The session the harness opened, read from the address it gave the agent. Null when that is not an Anchor session. */
export function sessionIdOf(cdpUrl: string | undefined): string | null {
  try {
    return new URL(cdpUrl ?? '').searchParams.get('sessionId');
  } catch {
    return null;
  }
}

/** The body of POST /v1/tools/perform-web-task for one task. The agent gets what any agent gets: the task. */
export function taskRequest(task: Task, entry: AnchorModel, maxSteps: number) {
  return {
    prompt: `${taskBrief(task)}\n\n${WALL_RULE}\n\nStart at ${task.start_url}, in the tab that is open. When you stop, answer in the requested format. ${REPORT}`,
    url: task.start_url,
    max_steps: maxSteps,
    async: true,
    output_schema: ANSWER,
    ...(entry.agent ? { agent: entry.agent } : {}),
    ...(entry.provider ? { provider: entry.provider } : {}),
    ...(entry.model ? { model: entry.model } : {}),
  };
}

/** The agent's answer as an object, whether Anchor returned it as JSON text or as an object. */
function parseAnswer(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === 'object') return Array.isArray(value) ? null : (value as Record<string, unknown>);
  const text = asText(value)?.trim();
  if (!text) return null;
  for (const candidate of [text, text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)]) {
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    } catch {
      // Not JSON as it stands: the next candidate is the part between the first and the last brace.
    }
  }
  return null;
}

/** An answer with its empty fields taken out: no stage, a total of 0 and empty text all mean nothing to report. */
function tidy(answer: Record<string, unknown>): Record<string, unknown> {
  const stage = asText(answer.claimed_stage);
  const amount = typeof answer.total_amount === 'number' && answer.total_amount > 0 ? answer.total_amount : undefined;
  return {
    status: answer.status,
    claimed_stage: stage && stage !== 'none' ? stage : undefined,
    total_amount: amount,
    total_currency: amount === undefined ? undefined : asText(answer.total_currency) || undefined,
    failure_code: asText(answer.failure_code) || undefined,
    message: asText(answer.message) || undefined,
  };
}

// Turns the last answer of GET /v1/tools/perform-web-task/{id}/status into the result the harness reads.
//
// A task that never ran (a model Anchor does not have, an agent the account may not use, a workflow that broke)
// says nothing about the agent on this store. It is reported as agent_error, which the harness leaves out of the
// score and runs again. A task that ran and then stopped, out of steps or on an error, is the agent's result.
// So is a task whose session ended on its credit limit or its time limit: `exitReason` is what the session gives
// as the reason it ended, when the caller has asked for it.
export function readAnswer(data: Record<string, unknown>, exitReason?: string | null): Record<string, unknown> {
  const outcome = asRecord(data.result);
  const ran = (Array.isArray(outcome.agents) ? outcome.agents : []).map(asRecord).at(-1) ?? {};
  const steps = asCount(outcome.steps);
  const tokens = asRecord(outcome.usage);
  const input = asCount(tokens.inputTokens);
  const output = asCount(tokens.outputTokens);
  const report = {
    steps,
    // Anchor reports one input count and one output count for the task. It does not split out cached tokens or
    // count model calls, so those are left for the harness to record as zero.
    usage:
      input === undefined || output === undefined
        ? undefined
        : { provider: asText(ran.provider), model: asText(ran.model), input_tokens: input, output_tokens: output },
  };
  const limit = exitReason ? SESSION_LIMITS[exitReason] : undefined;
  const stopped = (message: string) => {
    if (limit) return failed(limit.code, limit.message);
    return failed(OUT_OF_STEPS.test(message) ? 'out_of_steps' : steps ? 'agent_stopped' : 'agent_error', message);
  };
  if (String(data.status).toUpperCase() === 'FAILED') {
    return { ...stopped(asText(data.error) ?? 'The task failed without a message.'), ...report };
  }
  // Anchor marks a task as an error when the agent's own answer says it failed, and then carries that answer in
  // both fields. An answer in the requested format is the agent's report, whatever Anchor's mark says.
  const answer = [outcome.result, outcome.error].map(parseAnswer).find((found) => typeof found?.status === 'string');
  if (answer) return { ...finishResult(tidy(answer)), ...report };
  if (outcome.status === 'error') {
    const message = asText(outcome.error) ?? asText(outcome.result) ?? 'The task ended with an error and no message.';
    return { ...stopped(message), ...report };
  }
  const said = asText(outcome.result)?.slice(0, 300) ?? 'nothing';
  return { ...failed('no_answer', `The agent did not answer in the requested format. It said: ${said}`), ...report };
}
