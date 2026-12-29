// Checks one entry of a models file without a browser: two tool turns on a made-up page,
// then prints the tokens the board would record. Costs a few cents at most.
//   node examples/model-check.ts --model claude-opus-5-6 [--models examples/models.json]
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { type ModelSpec, openChat, type ToolDef, withDefaults } from './model-providers.ts';

const { values } = parseArgs({ options: { model: { type: 'string' }, models: { type: 'string' } } });
const file = path.resolve(values.models ?? path.join(import.meta.dirname, 'models.json'));
const entry = (JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, ModelSpec>)[values.model ?? ''];
if (!entry) {
  console.error(`No entry "${values.model}" in ${file}`);
  process.exit(2);
}
const spec = withDefaults(entry);

const tools: ToolDef[] = [
  { name: 'click', description: 'Click the element with this id from the latest page state.', parameters: { type: 'object', properties: { id: { type: 'integer' } }, required: ['id'] } },
  {
    name: 'finish',
    description: 'End the task and report what happened.',
    parameters: { type: 'object', properties: { status: { type: 'string', enum: ['completed', 'failed'] }, message: { type: 'string' } }, required: ['status'] },
  },
];
const filler = Array.from({ length: 120 }, (_, index) => `[${index + 10}] a "Catalogue link ${index + 1}"`).join('\n');
const page = (button: string) => `URL: https://shop.test/\nTitle: Test shop\nElements:\n[1] button "${button}"\n${filler}\nPage text: A made-up page for a model check.`;
const calls: Record<string, unknown>[] = [];
const chat = openChat(spec, {
  system: 'You are testing a tool loop. Follow the user instruction exactly, one tool call at a time.',
  tools,
  firstUser: `Click the button named "Add to cart", then click the button named "Checkout" when it appears, then call finish with status completed.\n\n${page('Add to cart')}`,
  maxOutputTokens: spec.max_tokens ?? 8_000,
  callTimeoutMs: 180_000,
  deadline: Date.now() + 600_000,
  sessionKey: `model-check-${Date.now()}`,
  onCall: (entry) => calls.push(entry),
});

const seen: string[] = [];
let done = false;
for (let turn = 0; turn < 6 && !done; turn++) {
  const reply = await chat.next();
  if (reply.refused) {
    seen.push(`refused: ${reply.refused}`);
    break;
  }
  if (reply.calls.length === 0) {
    seen.push(`text: ${reply.text.slice(0, 80)}`);
    chat.addUser('Continue with a tool call.');
    continue;
  }
  chat.addToolOutputs(
    reply.calls.map((call) => {
      seen.push(`${call.name}(${JSON.stringify(call.input)})`);
      if (call.name === 'finish') done = true;
      const text = call.name === 'finish' ? 'Recorded.' : page(turn === 0 ? 'Checkout' : 'Order summary');
      return { id: call.id, name: call.name, text };
    })
  );
}
console.log(JSON.stringify({ model: spec.model, provider: spec.provider, effort: spec.effort ?? null, temperature: spec.temperature ?? null, top_p: spec.top_p ?? null, max_tokens: spec.max_tokens ?? null, finished: done, turns: seen, usage: chat.usage, calls }, null, 2));
