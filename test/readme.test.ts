import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

const repo = path.join(import.meta.dirname, '..');
const readme = fs.readFileSync(path.join(repo, 'README.md'), 'utf8');
// What the README holds between the two marks of a generated block.
const blockOf = (name: string) => readme.match(new RegExp(`<!-- ${name}:begin -->\\n([\\s\\S]*?)\\n?<!-- ${name}:end -->`))?.[1];

test('the results, the store grid and the model board of the README are what the published results give', () => {
  // The script that writes them says, with --check, whether any of them is behind.
  const check = spawnSync(process.execPath, ['scripts/results-matrix.mjs', '--check'], { cwd: repo, encoding: 'utf8' });
  assert.equal(check.status, 0, check.stderr || 'run "npm run readme" and commit what it wrote');
  assert.ok((blockOf('results') ?? '').startsWith('**Anchor got the agent past the front door at '));
});

test('the model board of the README is the published board, row for row', () => {
  const block = blockOf('models');
  const file = path.join(repo, 'results/published/models/board.json');
  // Without a published board the README says nothing about models.
  if (!fs.existsSync(file)) return assert.equal(block, '');
  const board = JSON.parse(fs.readFileSync(file, 'utf8')) as {
    runs: number;
    tasks: string[];
    rows: { label: string; score: number; passed: number; graded: number; cost_per_task_usd: number | null }[];
  };
  // One line of the table per model, read here from the board file and not from the page's own reading of it:
  // by score, then by cost, with the score to one decimal place.
  const lines = (block ?? '').split('\n').filter((line) => /^\| \d* ?\| /.test(line));
  const expected = [...board.rows].sort((a, b) => b.score - a.score || (a.cost_per_task_usd ?? Infinity) - (b.cost_per_task_usd ?? Infinity));
  assert.equal(lines.length, board.rows.length);
  const shown = (value: number) => String(Math.round(value * 10) / 10);
  for (const [at, row] of expected.entries()) {
    const cells = lines[at].split('|').map((cell) => cell.trim());
    assert.equal(cells[2], row.label.replaceAll(' ', '&nbsp;'));
    assert.equal(cells[3], `${shown(row.score)}%`);
    assert.equal(cells[5], `${row.passed}&nbsp;of&nbsp;${row.graded}`);
    // Models on the same score share a rank: the rank is one more than the number of models above.
    assert.equal(Number(cells[1]), 1 + expected.filter((other) => other.score > row.score).length);
    // The score is the share of graded runs that passed when every run of the row is graded.
    if (row.graded === board.runs * board.tasks.length) assert.equal(shown(row.score), shown((100 * row.passed) / row.graded));
  }
  assert.match(block ?? '', /^### Same browser, \w+ models?\n/);
  assert.ok((block ?? '').includes(`${board.rows.length} models, ${board.tasks.length} stores, ${board.runs} runs per store`));
});

test('the README keeps its spacing without line breaks, and every picture stands in a paragraph', () => {
  // GitHub sets a picture as a word in a line, so the next block would touch it. A paragraph keeps them apart,
  // and a line break for spacing leaves either no gap or a double one.
  assert.doesNotMatch(readme, /<br\s*\/?>/);
  const pictures = readme.match(/<picture>/g)?.length ?? 0;
  assert.ok(pictures >= 5);
  assert.equal(readme.match(/<p>\n {2}<picture>\n[\s\S]*?\n {2}<\/picture>\n<\/p>/g)?.length, pictures);
  // The head is three centred paragraphs: the banner, the badges and the links to the sections.
  const head = readme.split('\n\n').slice(0, 3);
  assert.ok(head.every((part) => part.startsWith('<p align="center">\n') && part.endsWith('\n</p>')));
  assert.ok(head[0].includes('src="assets/banner.png"'));
  // Every link of the head leads to a heading the README has.
  const anchors = [...head[2].matchAll(/href="#([^"]+)"/g)].map(([, anchor]) => anchor);
  const headings = [...readme.matchAll(/^#{2,3} (.+)$/gm)].map(([, title]) =>
    title
      .toLowerCase()
      .replace(/[^a-z0-9 -]/g, '')
      .replace(/ /g, '-')
  );
  assert.ok(anchors.length >= 6);
  for (const anchor of anchors) assert.ok(headings.includes(anchor), `no heading for #${anchor}`);
});

test('every picture the README shows is in the repository', () => {
  const shown = [...readme.matchAll(/(?:src|srcset)="([^"]+)"/g)].map(([, source]) => source).filter((source) => !source.startsWith('https://'));
  assert.ok(shown.includes('assets/banner.png'));
  for (const source of shown) assert.ok(fs.existsSync(path.join(repo, source)), `${source} is missing`);
  // Each drawing has a light and a dark copy, and GitHub picks by the reader's theme.
  for (const source of shown.filter((file) => /-dark\.(svg|png)$/.test(file))) {
    assert.ok(shown.includes(source.replace('-dark.', '-light.')), `${source} has no light copy`);
  }
  // A recording or a picture linked in Markdown is there too.
  for (const [, source] of readme.matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)) {
    if (!source.startsWith('http')) assert.ok(fs.existsSync(path.join(repo, source)), `${source} is missing`);
  }
});
