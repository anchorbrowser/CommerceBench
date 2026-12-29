// The "Models" section: the browser held still, the model changed. It is drawn from
// results/published/models/board.json, the file the board command writes, and it is left
// out of the page when that file is not there.

const X_TICKS = [0.001, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50];
const round1 = (value) => (Math.round(value * 10) / 10).toFixed(1).replace(/\.0$/, '');
const money = (value) => `$${value < 0.1 ? value.toFixed(3) : value.toFixed(2)}`;
const tickMoney = (value) => `$${value < 0.01 ? value.toFixed(3) : value < 1 ? value.toFixed(2) : value}`;
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
/** A date as the page prints it, such as 29 December 2026. */
export const day = (iso) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const list = (names) => (names.length < 3 ? names.join(' and ') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

const WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
const inWords = (count) => WORDS[count] ?? String(count);

const STORE_NAME = /^[a-z0-9][a-z0-9.-]*$/i;
const BROWSERS = { local: 'the same local Chromium', cdp: 'the same browser, reached over CDP' };

/**
 * The board is a file, and what it holds lands in the page's HTML, in style attributes and in image
 * paths. So numbers must be numbers and a store name must look like one, and a file in another shape
 * stops the build instead of changing the page. Rows without a score are dropped, and rows whose
 * score does not cover every store go last, whatever order the file has them in.
 */
function readBoard(board) {
  const wrong = (what) => new Error(`The model board is not in the shape the board command writes: ${what}.`);
  const number = (value, what) => {
    if (typeof value !== 'number' || !Number.isFinite(value)) throw wrong(`${what} is not a number`);
    return value;
  };
  const maybe = (value, what) => (value === null || value === undefined ? null : number(value, what));
  const date = (value, what) => {
    if (value === null || value === undefined) return null;
    if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) throw wrong(`${what} is not a date`);
    return value;
  };
  if (!Array.isArray(board.rows) || !Array.isArray(board.tasks)) throw wrong('it needs a list of rows and a list of tasks');
  const runs = number(board.runs, 'runs');
  if (!Number.isInteger(runs) || runs < 1) throw wrong('runs is not a whole number of 1 or more');
  for (const site of board.tasks) if (typeof site !== 'string' || !STORE_NAME.test(site)) throw wrong(`${JSON.stringify(site)} is not a store name`);
  const rows = board.rows
    .filter((row) => row && row.score !== null && row.score !== undefined)
    .map((row) => {
      const label = String(row.label ?? row.agent ?? '');
      const of = (field) => `${field} of ${JSON.stringify(label)}`;
      const perTask = Object.fromEntries(
        board.tasks.map((site) => {
          const cell = row.per_task?.[site];
          return [site, cell ? { graded: number(cell.graded, of(`graded runs at ${site}`)), passed: number(cell.passed, of(`passed runs at ${site}`)) } : { graded: 0, passed: 0 }];
        })
      );
      const ungraded = board.tasks.filter((site) => perTask[site].graded === 0).length;
      return {
        label,
        vendor: row.vendor ? String(row.vendor) : '',
        browser: String(row.browser ?? ''),
        configs: Array.isArray(row.browser_configs) ? row.browser_configs.map(String) : [],
        score: number(row.score, of('score')),
        ci95: Array.isArray(row.ci95) ? [number(row.ci95[0], of('interval')), number(row.ci95[1], of('interval'))] : null,
        runScores: (Array.isArray(row.per_run_scores) ? row.per_run_scores : []).filter((score) => score !== null).map((score) => number(score, of('run scores'))),
        passed: number(row.passed, of('passed runs')),
        graded: number(row.graded, of('graded runs')),
        open: number(row.excluded_harness_errors ?? 0, of('harness errors')) + number(row.missing ?? 0, of('missing runs')),
        cost: maybe(row.cost_per_task_usd, of('cost')),
        seconds: maybe(row.duration_s?.mean, of('duration')),
        started: date(row.first_run_at, of('first run')),
        ended: date(row.last_run_at, of('last run')),
        perTask,
        ungraded,
        ranked: ungraded === 0,
      };
    })
    .sort((a, b) => Number(b.ranked) - Number(a.ranked));
  return { runs, tasks: board.tasks, rateDate: board.rate_card ? date(`${board.rate_card.date}T00:00:00Z`, 'the rate card date') : null, rows };
}

/** The section says every row ran in one browser, so a board that mixes setups is refused. */
function browserOf(rows, sessionConfig, esc) {
  // A row with every store graded lists every settings file the runs used. A row with gaps may list fewer.
  const base = (rows.find((row) => row.ranked) ?? rows[0]).configs;
  const same = rows.every((row) => row.browser === rows[0].browser && (row.ranked ? row.configs.join() === base.join() : row.configs.every((config) => base.includes(config))));
  if (!same || rows[0].browser.includes('+')) {
    throw new Error(`The model board compares models in one browser setup, and its rows ran in more than one: ${rows.map((row) => `${row.label} in ${row.browser} ${row.configs.join(' ')}`).join('; ')}.`);
  }
  if (rows[0].browser !== 'anchor') return { name: BROWSERS[rows[0].browser] ?? 'the same browser', settings: '' };
  const files = base.map(sessionConfig);
  const known = files.length > 0 && files.every(Boolean);
  return {
    name: known && files.every((file) => file.hardware === 'mac') ? 'the same Anchor session on Mac hardware' : 'the same Anchor browser session',
    settings: known ? ` The session settings are in ${list(files.map((file) => `<code>${esc(file.path)}</code>`))}.` : '',
  };
}

const DOT = 4.5;
const TAG = 9;
// Where a number may sit around its dot, nearest first. Straight above and below are left out, because the interval line runs there.
const SPOTS = [[15, -11], [-15, -11], [15, 11], [-15, 11], [22, 0], [-22, 0], [26, -20], [-26, -20], [26, 20], [-26, 20], [36, 0], [-36, 0]];

/**
 * A dot stays on its model's cost and score. Its number takes the nearest spot that is clear of the
 * other numbers, the other dots and the other models' interval lines.
 */
function tagSpots(points, frame) {
  const placed = [];
  return points.map((point, index) => {
    const free = ([dx, dy]) => {
      const [x, y] = [point.x + dx, point.y + dy];
      const inside = x - TAG >= frame.left && x + TAG <= frame.right && y - TAG >= frame.top && y + TAG <= frame.bottom;
      const clearOfTags = placed.every((tag) => Math.hypot(tag.x - x, tag.y - y) >= 2 * TAG + 1);
      const others = points.filter((other, at) => at !== index);
      const clearOfDots = others.every((other) => Math.hypot(other.x - x, other.y - y) >= TAG + DOT + 1);
      const clearOfLines = others.every((other) => Math.abs(other.x - x) >= TAG + 2 || y + TAG < other.top || y - TAG > other.bottom);
      return inside && clearOfTags && clearOfDots && clearOfLines;
    };
    const [dx, dy] = SPOTS.find(free) ?? SPOTS[0];
    placed.push({ x: point.x + dx, y: point.y + dy });
    return placed.at(-1);
  });
}

function scatter(rows, esc, { width, height, pad, kind }) {
  const priced = rows.filter((row) => row.cost > 0);
  if (priced.length < 2) return '';
  const frame = { left: pad.left, right: width - pad.right, top: pad.top, bottom: height - pad.bottom };
  const low = Math.min(...priced.map((row) => row.ci95?.[0] ?? row.score));
  const high = Math.max(...priced.map((row) => row.ci95?.[1] ?? row.score));
  const y0 = Math.max(0, Math.floor((low - 3) / 10) * 10);
  const y1 = Math.min(100, Math.ceil((high + 3) / 10) * 10);
  const x0 = Math.log10(Math.min(...priced.map((row) => row.cost))) - 0.22;
  const x1 = Math.log10(Math.max(...priced.map((row) => row.cost))) + 0.22;
  const x = (cost) => frame.left + ((Math.log10(cost) - x0) / (x1 - x0)) * (frame.right - frame.left);
  const y = (score) => frame.bottom - ((score - y0) / (y1 - y0)) * (frame.bottom - frame.top);
  const at = (value) => value.toFixed(1);

  const yTicks = [];
  for (let tick = y0; tick <= y1; tick += 10) yTicks.push(tick);
  const xTicks = X_TICKS.filter((tick) => Math.log10(tick) >= x0 && Math.log10(tick) <= x1);
  // Every tick keeps its line. A price that would run into the one before it is not printed.
  let printedTo = -Infinity;
  const xLabel = (tick) => {
    const half = (tickMoney(tick).length * 7) / 2;
    if (x(tick) - half < printedTo + 6) return '';
    printedTo = x(tick) + half;
    return `<text class="tick" x="${at(x(tick))}" y="${frame.bottom + 18}" text-anchor="middle">${tickMoney(tick)}</text>`;
  };
  const grid = [
    ...yTicks.map((tick) => `<line class="grid" x1="${frame.left}" x2="${frame.right}" y1="${at(y(tick))}" y2="${at(y(tick))}"/><text class="tick" x="${frame.left - 9}" y="${at(y(tick) + 4)}" text-anchor="end">${tick}%</text>`),
    ...xTicks.map((tick) => `<line class="grid" x1="${at(x(tick))}" x2="${at(x(tick))}" y1="${frame.top}" y2="${frame.bottom}"/>${xLabel(tick)}`),
  ].join('');

  // The interval line of a model runs from the top of its interval to the bottom. A model without one has a line of no length.
  const points = priced.map((row) => ({ row, x: x(row.cost), y: y(row.score), top: y(row.ci95?.[1] ?? row.score), bottom: y(row.ci95?.[0] ?? row.score) }));
  const tags = tagSpots(points, frame);
  // The interval lines are drawn first, so no line crosses a number.
  const whiskers = points.filter((point) => point.row.ci95).map((point) => `<line class="whisker" x1="${at(point.x)}" x2="${at(point.x)}" y1="${at(point.bottom)}" y2="${at(point.top)}"/>`).join('');
  const marks = points
    .map(({ row, x: cx, y: cy }, index) => {
      const tag = tags[index];
      const interval = row.ci95 ? `, 95% interval ${round1(row.ci95[0])} to ${round1(row.ci95[1])}` : '';
      const tip = esc(`${row.label}: ${round1(row.score)}% of stores, ${money(row.cost)} per store${interval}`);
      return `<g class="point${row.ranked ? '' : ' open'}" tabindex="0" role="img" aria-label="${tip}" data-tip="${tip}"><line class="lead" x1="${at(cx)}" y1="${at(cy)}" x2="${at(tag.x)}" y2="${at(tag.y)}"/><circle class="at" cx="${at(cx)}" cy="${at(cy)}" r="${DOT}"/><circle class="tag" cx="${at(tag.x)}" cy="${at(tag.y)}" r="${TAG}"/><text x="${at(tag.x)}" y="${at(tag.y)}" dy="4" text-anchor="middle">${rows.indexOf(row) + 1}</text></g>`;
    })
    .join('');

  const summary = priced.map((row) => `${row.label} ${round1(row.score)}% at ${money(row.cost)} per store`).join('; ');
  return `<svg class="${kind}" viewBox="0 0 ${width} ${height}" role="group" aria-label="${esc(`Stores passed against cost per store for each model. ${summary}.`)}">
      ${grid}
      <text class="axis" x="${at((frame.left + frame.right) / 2)}" y="${height - 10}" text-anchor="middle">Cost per store in model tokens, log scale</text>
      <text class="axis" x="14" y="${at((frame.top + frame.bottom) / 2)}" text-anchor="middle" transform="rotate(-90 14 ${at((frame.top + frame.bottom) / 2)})">Stores passed</text>
      ${whiskers}
      ${marks}
    </svg>`;
}

/** Two drawings of the same plot, so the text stays readable on a phone. CSS shows one of them. */
function plot(rows, esc) {
  const wide = scatter(rows, esc, { width: 500, height: 468, pad: { left: 48, right: 14, top: 16, bottom: 52 }, kind: 'wide' });
  if (!wide) return '';
  const narrow = scatter(rows, esc, { width: 360, height: 340, pad: { left: 46, right: 12, top: 14, bottom: 52 }, kind: 'narrow' });
  const hollow = rows.some((row) => !row.ranked && row.cost > 0) ? ' A hollow number is a score that does not cover every store.' : '';
  return `<figure class="plot">
    ${wide}
    ${narrow}
    <figcaption>Each dot is a model, with its number from the table. The line through it is the 95% interval of its score. Further left is cheaper, higher is better.${hollow}</figcaption>
  </figure>`;
}

function modelRows(rows, esc) {
  const body = rows
    .map((row, index) => {
      const interval = row.ci95 ? `<small>${round1(row.ci95[0])} to ${round1(row.ci95[1])}</small>` : '';
      const tip = esc(row.runScores.length > 1 ? `Run by run: ${row.runScores.map((score) => `${round1(score)}%`).join(', ')}` : `${row.passed} of ${plural(row.graded, 'graded run')} passed`);
      const whisker = row.ci95 ? `<i class="m-ci" style="left:${row.ci95[0]}%;width:${(row.ci95[1] - row.ci95[0]).toFixed(2)}%"></i>` : '';
      const gap = row.ranked ? (row.open > 0 ? `${plural(row.open, 'run')} not graded` : '') : `${plural(row.ungraded, 'store')} not graded, so not ranked`;
      return `<div class="m-row" role="row">
      <div class="m-name" role="cell"><i class="m-n${row.ranked ? '' : ' open'}" aria-hidden="true">${index + 1}</i><span><strong>${esc(row.label)}</strong><small>${esc(row.vendor)}</small>${gap ? `<span class="who agent">${gap}</span>` : ''}</span></div>
      <div class="m-score" role="cell"><b>${round1(row.score)}%</b>${interval}</div>
      <div class="m-bar" role="cell" tabindex="0" data-tip="${tip}"><i class="m-fill" style="width:${row.score}%"></i>${whisker}<span class="vh">${tip}</span></div>
      <div class="m-num" role="cell"><b>${row.cost === null ? 'n/a' : money(row.cost)}</b><small>per store</small></div>
      <div class="m-num" role="cell"><b>${row.seconds === null ? 'n/a' : `${Math.round(row.seconds)} s`}</b><small>per store</small></div>
    </div>`;
    })
    .join('\n');
  return `<div class="m-rows" role="table" aria-label="Score, cost and time for each model">
    <div class="m-row m-head" role="row"><span role="columnheader">Model</span><span role="columnheader">Stores passed</span><span role="columnheader">95% interval</span><span role="columnheader">Cost per store</span><span role="columnheader">Time per store</span></div>
${body}
  </div>`;
}

function storeGrid(board, esc, logo) {
  const { rows, runs } = board;
  const passes = (site) => rows.reduce((sum, row) => sum + row.perTask[site].passed, 0);
  const sites = [...board.tasks].sort((a, b) => passes(b) - passes(a) || a.localeCompare(b));
  const head = sites.map((site) => `<span class="g-site" role="columnheader" data-tip="${esc(site)}">${logo(site, 20)}<span class="vh">${esc(site)}</span></span>`).join('');
  // A cell is filled from the bottom by the share of its runs that passed, so it reads without its colour.
  const filled = (share) => `<i class="g-cell ${share === 1 ? 'full' : share === 0 ? 'zero' : 'part'}" style="--pass:${share.toFixed(3)}"`;
  const body = rows
    .map((row) => {
      const cells = sites
        .map((site) => {
          const cell = row.perTask[site];
          if (cell.graded === 0) return `<i class="g-cell none" role="cell" data-tip="${esc(`${site}: not graded`)}"><span class="vh">not graded</span></i>`;
          return `${filled(cell.passed / cell.graded)} role="cell" data-tip="${esc(`${site}: ${cell.passed} of ${plural(cell.graded, 'run')} passed`)}"><span class="vh">${cell.passed} of ${cell.graded}</span></i>`;
        })
        .join('');
      return `<div class="g-row" role="row"><span class="g-name" role="rowheader">${esc(row.label)}</span>${cells}</div>`;
    })
    .join('\n');
  const keys = runs === 1 ? [[1, 'Passed'], [0, 'Did not pass']] : [[1, 'Passed every run'], [0.5, 'Passed some runs, filled by their share'], [0, 'Passed none']];
  const open = rows.some((row) => row.ungraded > 0) ? '<li><i class="g-cell none"></i>Not graded</li>' : '';
  return `<div class="scroll g-scroll"><div class="g-grid" role="table" aria-label="Runs passed by each model at each store" style="--sites:${sites.length}">
    <div class="g-row g-head" role="row"><span class="g-name" role="columnheader">Store</span>${head}</div>
${body}
  </div></div>
  <ul class="legend g-legend">${keys.map(([share, text]) => `<li>${filled(share)}></i>${text}</li>`).join('')}${open}</ul>`;
}

/** Returns the section's HTML, or an empty string when there is no board to show. */
export function modelsSection(file, { esc, logo, sessionConfig, repoUrl }) {
  if (!file) return '';
  const board = readBoard(file);
  const { rows, runs, tasks } = board;
  if (rows.length === 0) return '';
  const browser = browserOf(rows, sessionConfig, esc);
  const started = rows.map((row) => row.started).filter(Boolean).sort()[0];
  const ended = rows.map((row) => row.ended).filter(Boolean).sort().at(-1);
  const dates = started && ended ? (day(started) === day(ended) ? ` on ${day(started)}` : `, ${day(started)} to ${day(ended)}`) : '';

  // Scores compare only when they cover the same stores, so the findings are read from the ranked rows.
  const ranked = rows.filter((row) => row.ranked);
  const unranked = rows.filter((row) => !row.ranked);
  const scores = ranked.map((row) => row.score);
  const overlap = ranked.every((row) => row.ci95) && Math.max(...ranked.map((row) => row.ci95[0])) <= Math.min(...ranked.map((row) => row.ci95[1]));
  const close = ranked.length > 1 ? ` The scores sit within ${round1(Math.max(...scores) - Math.min(...scores))} points of each other${overlap ? ', and their 95% intervals overlap' : ''}.` : '';
  const costs = ranked.map((row) => row.cost).filter((cost) => cost > 0);
  const spread = costs.length > 1 ? Math.round(Math.max(...costs) / Math.min(...costs)) : 0;
  const price = spread > 1 ? ` The cost per store differs ${spread}-fold.` : '';
  const held = unranked.length
    ? ` ${list(unranked.map((row) => esc(row.label)))} ${unranked.length === 1 ? 'is listed last without a rank: its score does' : 'are listed last without a rank: their scores do'} not cover every store.`
    : '';

  const measure =
    runs === 1
      ? 'Score is the share of stores passed in one run, so a single try decides each store. The interval is over stores.'
      : `Score is the share of stores passed, averaged over the ${runs} runs. The interval is over stores, so ${runs * tasks.length} runs are not read as ${runs * tasks.length} independent tries.`;
  const rate = board.rateDate ? ` at list prices read on ${day(board.rateDate)}` : '';
  return `<section id="models" class="panel">
  <div class="panel-head"><h2>Same browser, ${inWords(rows.length)} ${rows.length === 1 ? 'model' : 'models'}: who finishes checkout, and at what cost?</h2><p>Here the browser stays the same and the model changes. Every model drove the same agent, with the same prompt, tools and limits, through ${browser.name}: ${runs === 1 ? 'one run' : `${runs} runs`} per store${dates}.${close}${price}${held}</p></div>
  <div class="m-wrap">
  ${plot(rows, esc)}
  ${modelRows(rows, esc)}
  </div>
  <h3 class="g-title">Store by store, model by model</h3>
  ${storeGrid(board, esc, logo)}
  <p class="m-note">${measure} Cost is model tokens${rate}, with cached and uncached input priced apart; browser time is not in it. Time runs from the agent getting the task to its answer. Failed runs count in all three. Runs the harness could not grade are left out.${browser.settings} <a href="${esc(repoUrl)}/tree/main/results/published/models">The table behind this section is in the repository.</a> Its run rows and recordings are not: these runs gave the stores shopper details they can verify.</p>
</section>`;
}
