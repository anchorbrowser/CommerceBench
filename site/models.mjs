// The "Models" section: the browser held still, the model changed. It is drawn from
// results/published/models/board.json, the file the board command writes, and it is left
// out of the page when that file is not there. The README shows the same board as a table.
import fs from 'node:fs';
import path from 'node:path';

/** The published board, or null while none is published. `published` is the folder results/published. */
export function publishedBoard(published) {
  const file = path.join(published, 'models/board.json');
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Error(`results/published/models/board.json is not valid JSON: ${error.message}`);
  }
}

/** The board names each session settings file by its file name. This says what is in the ones the repository has. */
export const sessionConfigIn = (repo) => (name) => {
  const file = path.join(repo, 'configs/anchor', path.basename(name));
  return fs.existsSync(file) ? { path: `configs/anchor/${path.basename(name)}`, hardware: JSON.parse(fs.readFileSync(file, 'utf8')).session?.hardware ?? null } : null;
};

const X_TICKS = [0.001, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50];
const round1 = (value) => (Math.round(value * 10) / 10).toFixed(1).replace(/\.0$/, '');
/** A gap between two scores, such as 3.3 points. A gap too small to print as a number is still said to be one. */
const points = (gap) => (gap > 0 && round1(gap) === '0' ? 'under 0.1 points' : `${round1(gap)} ${round1(gap) === '1' ? 'point' : 'points'}`);
const money = (value) => `$${value < 0.1 ? value.toFixed(3) : value.toFixed(2)}`;
const tickMoney = (value) => `$${value < 0.01 ? value.toFixed(3) : value < 1 ? value.toFixed(2) : value}`;
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
/** A date as the page prints it, such as 29 December 2026. */
export const day = (iso) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const list = (names) => (names.length < 3 ? names.join(' and ') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

const WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
const inWords = (count) => WORDS[count] ?? String(count);
const capital = (word) => `${word.charAt(0).toUpperCase()}${word.slice(1)}`;

const STORE_NAME = /^[a-z0-9][a-z0-9.-]*$/i;
const BROWSERS = { local: 'the same local Chromium', cdp: 'the same browser, reached over CDP' };

/**
 * The board is a file, and what it holds lands in the page's HTML, in style attributes and in image
 * paths. So numbers must be numbers and a store name must look like one, and a file in another shape
 * stops the build instead of changing the page. Rows without a score are dropped. The rest are listed by
 * score, and by cost where the score is the same, whatever order the file has them in. Rows whose score does
 * not cover every store go last and get no rank. Models on the same score share one.
 */
function readBoard(board) {
  const wrong = (what) => new Error(`The model board is not in the shape the board command writes: ${what}.`);
  // The board holds counts, shares, dollars and seconds. None of them is below 0, and a share is at most 100.
  const number = (value, what, most = Infinity) => {
    if (typeof value !== 'number' || !Number.isFinite(value)) throw wrong(`${what} is not a number`);
    if (value < 0 || value > most) throw wrong(`${what} is ${value}, which is ${value < 0 ? 'below 0' : `above ${most}`}`);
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
  if (new Set(board.tasks).size < board.tasks.length) throw wrong('a store is listed twice');
  const rows = board.rows
    .filter((row) => row && row.score !== null && row.score !== undefined)
    .map((row) => {
      const label = String(row.label ?? row.agent ?? '');
      const of = (field) => `${field} of ${JSON.stringify(label)}`;
      const perTask = Object.fromEntries(
        board.tasks.map((site) => {
          const cell = row.per_task?.[site];
          if (!cell) return [site, { graded: 0, passed: 0 }];
          const graded = number(cell.graded, of(`graded runs at ${site}`));
          return [site, { graded, passed: number(cell.passed, of(`passed runs at ${site}`), graded) }];
        })
      );
      const ungraded = board.tasks.filter((site) => perTask[site].graded === 0).length;
      // The upper end of the interval is a share, and the lower end is no more than the upper one.
      const upper = Array.isArray(row.ci95) ? number(row.ci95[1], of('interval'), 100) : null;
      return {
        label,
        vendor: row.vendor ? String(row.vendor) : '',
        browser: String(row.browser ?? ''),
        configs: Array.isArray(row.browser_configs) ? row.browser_configs.map(String) : [],
        score: number(row.score, of('score'), 100),
        ci95: upper === null ? null : [number(row.ci95[0], of('interval'), upper), upper],
        runScores: (Array.isArray(row.per_run_scores) ? row.per_run_scores : []).filter((score) => score !== null).map((score) => number(score, of('run scores'), 100)),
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
    .sort((a, b) => Number(b.ranked) - Number(a.ranked) || b.score - a.score || (a.cost ?? Infinity) - (b.cost ?? Infinity));
  for (const row of rows) row.rank = row.ranked ? 1 + rows.filter((other) => other.ranked && other.score > row.score).length : null;
  return { runs, tasks: board.tasks, rateDate: board.rate_card ? date(`${board.rate_card.date}T00:00:00Z`, 'the rate card date') : null, rows };
}

/** The section says every row ran in one browser, so a board that mixes setups is refused. */
function browserOf(rows, sessionConfig) {
  // A row with every store graded lists every settings file the runs used. A row with gaps may list fewer.
  const base = (rows.find((row) => row.ranked) ?? rows[0]).configs;
  const same = rows.every((row) => row.browser === rows[0].browser && (row.ranked ? row.configs.join() === base.join() : row.configs.every((config) => base.includes(config))));
  if (!same || rows[0].browser.includes('+')) {
    throw new Error(`The model board compares models in one browser setup, and its rows ran in more than one: ${rows.map((row) => `${row.label} in ${row.browser} ${row.configs.join(' ')}`).join('; ')}.`);
  }
  if (rows[0].browser !== 'anchor') return { name: Object.hasOwn(BROWSERS, rows[0].browser) ? BROWSERS[rows[0].browser] : 'the same browser', paths: [] };
  const files = base.map(sessionConfig);
  const known = files.length > 0 && files.every(Boolean);
  return {
    name: known && files.every((file) => file.hardware === 'mac') ? 'the same Anchor session on Mac hardware' : 'the same Anchor browser session',
    paths: known ? files.map((file) => file.path) : [],
  };
}

/**
 * One drawing per vendor, defined once and used wherever a model is named. A vendor this repository has no
 * mark for gets the first letter of its name on a filled square.
 */
function vendorMarks(rows, vendorIcon, esc) {
  const ids = new Map();
  const symbols = [];
  // A model the board gives no vendor stands for itself.
  const key = (row) => row.vendor || row.label;
  for (const row of rows) {
    if (ids.has(key(row))) continue;
    ids.set(key(row), `v${ids.size + 1}`);
    const letter = `<rect x="2" y="2" width="20" height="20" rx="6"/><text x="12" y="16.4" text-anchor="middle" style="font:700 12px var(--sans);fill:var(--paper)">${esc(([...key(row).trim()][0] ?? '').toUpperCase())}</text>`;
    const drawing = (row.vendor && vendorIcon(row.vendor)) || letter;
    symbols.push(`<symbol id="${ids.get(key(row))}" viewBox="0 0 24 24">${drawing}</symbol>`);
  }
  const id = (row) => ids.get(key(row));
  return {
    defs: `<svg class="v-defs" width="0" height="0" aria-hidden="true">${symbols.join('')}</svg>`,
    id,
    mark: (row, size) => `<svg class="v-mark" width="${size}" height="${size}" aria-hidden="true"><use href="#${id(row)}"/></svg>`,
  };
}

/** The models no other model beats on both counts: as high a score for less, or a higher score for as little. */
function frontier(rows, of) {
  const ranked = rows.filter((row) => row.ranked && of(row) > 0);
  return ranked.filter((row) => !ranked.some((other) => other.score >= row.score && of(other) <= of(row) && (other.score > row.score || of(other) < of(row))));
}

/**
 * What stands out, above the table: the top score, the lowest cost and the fastest. Models on the same score
 * share the top, so none of them is named for it.
 */
function picks(rows, marks, esc) {
  const ranked = rows.filter((row) => row.ranked);
  if (ranked.length < 2) return '';
  const least = (among, of) => among.reduce((lowest, row) => (of(row) < of(lowest) ? row : lowest));
  const named = (row) => `${marks.mark(row, 22)}<span>${esc(row.label)}</span>`;
  // The rows come sorted by score.
  const best = ranked[0].score;
  const tops = ranked.filter((row) => row.score === best);
  const next = ranked.find((row) => row.score < best);
  const lead = next ? `, ${points(best - next.score)} above the next model` : '';
  const behind = (row) => (row.score < best ? `${points(best - row.score)} below the top score` : 'at the top score');
  const who = tops.length === 1 ? named(tops[0]) : `<span>${capital(inWords(tops.length))} models tied</span>`;
  const found = [['Top score', who, `${round1(best)}% of stores${tops.length === 1 ? '' : ' each'}${lead}`, `${round1(best)}%`]];
  // A model is picked out for its cost or its time only when the models differ in it as the page prints it. Of
  // the models that print the same, the one higher in the table is named.
  const priced = ranked.filter((row) => row.cost > 0);
  const cheap = priced.length > 1 ? least(priced, (row) => Number(money(row.cost).slice(1))) : null;
  if (cheap && priced.some((row) => money(row.cost) !== money(cheap.cost))) found.push(['Lowest cost', named(cheap), `${money(cheap.cost)} per store, ${behind(cheap)}`, money(cheap.cost)]);
  const timed = ranked.filter((row) => row.seconds > 0);
  const fast = timed.length > 1 ? least(timed, (row) => Math.round(row.seconds)) : null;
  if (fast && timed.some((row) => Math.round(row.seconds) !== Math.round(fast.seconds))) found.push(['Fastest', named(fast), `${Math.round(fast.seconds)} s per store, ${behind(fast)}`, `${Math.round(fast.seconds)} s`]);
  if (found.length < 2) return '';
  // A wide screen shows the sentence, a narrow one the number alone.
  return `<div class="m-picks">${found.map(([kind, who, fact, short]) => `<div class="m-pick"><span class="m-pick-k">${kind}</span><strong>${who}</strong><span class="m-pick-f">${fact}</span><b class="m-pick-v" aria-hidden="true">${short}</b></div>`).join('')}</div>`;
}

const DOT = 4.5;
// The line that joins a dot to its name, when the name stands right above or below it.
const STEM = 8;
const TAG_H = 18;
// What a name's label holds beside the name: the vendor's mark, and the room around the two.
const TAG_PAD = 24;
const AXES = {
  cost: { of: (row) => row.cost, log: true, tick: tickMoney, title: 'Cost per store in model tokens, log scale', unit: (row) => `${money(row.cost)} per store` },
  time: { of: (row) => row.seconds, log: false, tick: (value) => `${value} s`, title: 'Time per store', unit: (row) => `${Math.round(row.seconds)} s per store` },
};

// The width of each character in the page's sans at weight 500 and 12px, to the half pixel, as a browser measured
// them. A browser sets a whole name a little narrower than their sum, because it moves some pairs of letters closer.
const GLYPHS = new Map(
  [
    [2.5, ' '], [3, "',.:;Iijl|"], [3.5, '!'], [4.5, '1frt'], [5, '"()*[]{}'], [5.5, '/J\\_'], [6, '-sz'], [6.5, '27+<=>^ackvy~'], [7, '358?FLeoux'],
    [7.5, '469$BESZbdghnpq'], [8, '0PRT'], [8.5, '#KUXY\u2026'], [9, '&ACDGHNV'], [9.5, '%OQw'], [10.5, '@'], [11, 'Mm'], [13, 'W'],
  ].flatMap(([width, chars]) => [...chars].map((char) => [char, width]))
);
/** The width of a name in the plot. A character that was not measured counts as a wide one. */
const textWidth = (text) => Math.ceil([...text].reduce((sum, char) => sum + (GLYPHS.get(char) ?? 9.5), 0));

/** A name as short as the plot needs it: a bracketed ending goes first, then the end of the name. */
function shortName(label, max) {
  const name = [...label].length <= max ? label : label.replace(/\s*\([^)]*\)\s*$/, '');
  const chars = [...name];
  return chars.length <= max ? name : `${chars.slice(0, max - 1).join('').trimEnd()}\u2026`;
}

const apart = (a, b, gap) => a.right + gap <= b.left || b.right + gap <= a.left || a.bottom + gap <= b.top || b.bottom + gap <= a.top;

/**
 * The places a name can take by its dot: above or below it, centred on the dot or with more of the name to one
 * side, and right beside the dot. Each place counts how far it is from the dot. A name above or below its dot is
 * joined to it by a line, so a name that stands over several dots still shows which one it names.
 */
function spotsFor(point, frame, belowFirst) {
  const spots = [];
  const add = (left, top, lead, far) => {
    const spot = { left, right: left + point.width, top, bottom: top + TAG_H, lead, far };
    if (spot.left >= frame.left + 2 && spot.right <= frame.right - 2 && spot.top >= frame.top + 2 && spot.bottom <= frame.bottom - 2) spots.push(spot);
  };
  for (let level = 0; level < 4; level++) {
    for (const side of belowFirst ? [1, -1] : [-1, 1]) {
      for (const [share, aside] of [[0.5, 0], [0.25, 1], [0.75, 1], [0.1, 2], [0.9, 2]]) {
        const away = DOT + STEM + level * (TAG_H + 6);
        const left = Math.min(Math.max(point.x - point.width * share, frame.left + 2), frame.right - 2 - point.width);
        const top = side < 0 ? point.y - away - TAG_H : point.y + away;
        // The line keeps clear of other dots from a little way off its own dot, so dots on one score can stand close.
        const lead = { left: point.x - 1, right: point.x + 1, top: side < 0 ? top + TAG_H : point.y + DOT + 3, bottom: side < 0 ? point.y - DOT - 3 : top, thin: true };
        // Pushed in from the edge of the plot, a name may no longer stand over its dot.
        if (left + 8 <= point.x && point.x <= left + point.width - 8) add(left, top, lead, level * 10 + aside);
      }
    }
  }
  // Beside the dot, for dots that stand one above the other.
  for (const left of [point.x + DOT + 5, point.x - DOT - 5 - point.width]) add(left, point.y - TAG_H / 2, null, 4);
  return spots;
}

// What a model without its name counts for, more than any set of places does.
const UNNAMED = 3000;
// What a name over the frontier line counts for: more than a name one level farther from its dot.
const ON_LINE = 15;

/**
 * Where each model's name sits. Scores sit close together and costs lie far apart, so the dots form a band, and
 * a name has to stay clear of the other dots, the other names and the lines that lead to them. It keeps off the
 * frontier line too, as long as it has another place. Along the band the names go above and below by turns.
 * Taking the nearest free place for one name can leave none for the next, so the places are searched for the set
 * that names the most models and keeps the names nearest their dots. A model on the frontier counts three times.
 * A name with no free place is left out: the table names every model. The search ends after a fixed number of
 * steps, so on a board crowded enough to use them all, a name it had not placed by then is left out as well.
 */
function placeTags(points, frame, lines) {
  const dots = points.map((point) => ({ left: point.x - DOT, right: point.x + DOT, top: point.y - DOT, bottom: point.y + DOT }));
  const leftToRight = points.map((_, index) => index).sort((a, b) => points[a].x - points[b].x);
  // A name keeps 4 units from a dot and from another name. A line that leads to a name keeps 3 from everything.
  const clear = (spot, other) => apart(spot, other, other.thin ? 3 : 4) && (!spot.lead || apart(spot.lead, other, 3));
  // A place over another model's dot is never free, so it is dropped before the search. A place over the frontier
  // line counts as farther away, so it is taken only when nothing nearer is free. The nearest places come first.
  const spots = points.map((point, index) => {
    if (point.width > frame.right - frame.left - 4) return [];
    return spotsFor(point, frame, leftToRight.indexOf(index) % 2 === 1)
      .filter((spot) => dots.every((dot, at) => at === index || clear(spot, dot)))
      .map((spot) => (lines.every((line) => clear(spot, line)) ? spot : { ...spot, far: spot.far + ON_LINE }))
      .sort((a, b) => a.far - b.far);
  });
  const weight = points.map((point) => (point.front ? 3 : 1));
  // The model with the fewest places chooses first.
  const order = [...leftToRight].sort((a, b) => spots[a].length - spots[b].length);
  // The least the models still to choose can add. A way through that cannot beat the best one found is left early.
  const toCome = order.map(() => 0).concat(0);
  for (let at = order.length - 1; at >= 0; at--) toCome[at] = toCome[at + 1] + weight[order[at]] * (spots[order[at]][0]?.far ?? UNNAMED);
  const tags = points.map(() => null);
  const taken = [];
  let best = { far: Infinity, tags };
  let steps = 0;
  const walk = (at, far) => {
    // The first way through always ends, so there is a set of places to return when the steps run out.
    if (far + toCome[at] >= best.far || steps++ > 200_000) return;
    if (at === order.length) {
      best = { far, tags: [...tags] };
      return;
    }
    const index = order[at];
    for (const spot of spots[index]) {
      const next = far + weight[index] * spot.far;
      if (next + toCome[at + 1] >= best.far) break;
      if (!taken.every((other) => clear(spot, other))) continue;
      tags[index] = spot;
      taken.push(spot, ...(spot.lead ? [spot.lead] : []));
      walk(at + 1, next);
      taken.length -= spot.lead ? 2 : 1;
    }
    tags[index] = null;
    walk(at + 1, far + weight[index] * UNNAMED);
  };
  walk(0, 0);
  return best.tags;
}

/** Ticks at a round step of 5 or more, no more than seven of them however long the axis is. */
function linearTicks(low, high) {
  const rough = (high - low) / 6;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = Math.max(5, [1, 2, 2.5, 5, 10].map((times) => times * power).find((size) => size >= rough));
  const ticks = [];
  for (let tick = Math.ceil(low / step) * step; tick <= high; tick += step) ticks.push(tick);
  return ticks;
}

/** One drawing of the plot: the score of each model against what it costs, or against the time it takes. */
function chart(rows, marks, esc, { mode, front }, { width, height, pad, kind, maxChars }) {
  const axis = AXES[mode];
  const shown = rows.filter((row) => axis.of(row) > 0);
  const frame = { left: pad.left, right: width - pad.right, top: pad.top, bottom: height - pad.bottom };
  const low = Math.min(...shown.map((row) => Math.min(row.score, row.ci95?.[0] ?? row.score)));
  const high = Math.max(...shown.map((row) => Math.max(row.score, row.ci95?.[1] ?? row.score)));
  const y0 = Math.max(0, Math.floor((low - 3) / 10) * 10);
  const y1 = Math.min(100, Math.ceil((high + 3) / 10) * 10);
  const values = shown.map(axis.of);
  const [least, most] = [Math.min(...values), Math.max(...values)];
  const margin = Math.max((most - least) * 0.14, 5);
  let [x0, x1] = axis.log ? [Math.log10(least) - 0.17, Math.log10(most) + 0.17] : [Math.max(0, least - margin), most + margin];
  const inView = (tick) => Math.log10(tick) >= x0 && Math.log10(tick) <= x1;
  // Costs that all lie between two ticks would leave the axis without a line, so it is widened to the ticks on either side.
  if (axis.log && !X_TICKS.some(inView)) {
    const below = X_TICKS.filter((tick) => tick < least).at(-1);
    const above = X_TICKS.find((tick) => tick > most);
    if (below) x0 = Math.log10(below) - 0.03;
    if (above) x1 = Math.log10(above) + 0.03;
  }
  const along = (value) => ((axis.log ? Math.log10(value) : value) - x0) / (x1 - x0);
  const x = (value) => frame.left + along(value) * (frame.right - frame.left);
  const y = (score) => frame.bottom - ((score - y0) / (y1 - y0)) * (frame.bottom - frame.top);
  const at = (value) => value.toFixed(1);

  const yTicks = [];
  for (let tick = y0; tick <= y1; tick += 10) yTicks.push(tick);
  const xTicks = axis.log ? X_TICKS.filter(inView) : linearTicks(x0, x1);
  // Every tick keeps its line. A label that would run into the one before it is not printed, and a label at
  // the edge is moved in so that it ends with the drawing.
  let printedTo = -Infinity;
  const xLabel = (tick) => {
    const half = (axis.tick(tick).length * 6.8) / 2;
    const middle = Math.min(x(tick), width - half);
    if (middle - half < printedTo + 6) return '';
    printedTo = middle + half;
    return `<text class="tick" x="${at(middle)}" y="${frame.bottom + 17}" text-anchor="middle">${axis.tick(tick)}</text>`;
  };
  const grid = [
    ...yTicks.map((tick) => `<line class="grid" x1="${frame.left}" x2="${frame.right}" y1="${at(y(tick))}" y2="${at(y(tick))}"/><text class="tick" x="${frame.left - 8}" y="${at(y(tick) + 4)}" text-anchor="end">${tick}%</text>`),
    ...xTicks.map((tick) => `<line class="grid" x1="${at(x(tick))}" x2="${at(x(tick))}" y1="${frame.top}" y2="${frame.bottom}"/>${xLabel(tick)}`),
  ].join('');

  const points = shown.map((row) => {
    const name = shortName(row.label, maxChars);
    return { row, name, x: x(axis.of(row)), y: y(row.score), front: front.includes(row), width: textWidth(name) + TAG_PAD };
  });
  // The line starts at the first model on the frontier and steps up at each one after it: between two of them
  // the best score there is still the lower one. From the last model it runs on to the edge.
  const corners = front.flatMap((row, index) => [...(index > 0 ? [[x(axis.of(row)), y(front[index - 1].score)]] : []), [x(axis.of(row)), y(row.score)]]);
  if (corners.length) corners.push([frame.right, corners.at(-1)[1]]);
  const line = corners.length ? `<polyline class="frontier" points="${corners.map(([px, py]) => `${at(px)},${at(py)}`).join(' ')}"/>` : '';
  const steps = corners.slice(1).map(([px, py], index) => {
    const [qx, qy] = corners[index];
    return { left: Math.min(px, qx) - 1, right: Math.max(px, qx) + 1, top: Math.min(py, qy) - 1, bottom: Math.max(py, qy) + 1, thin: true };
  });
  const tags = placeTags(points, frame, steps);
  // The interval of a score is a line through its dot. A line for every model at once hides the plot, so the
  // page shows the line of the model that is pointed at. The table has every interval in numbers.
  const whiskers = points
    .filter((point) => point.row.ci95)
    .map((point) => `<line class="whisker" data-m="${rows.indexOf(point.row) + 1}" x1="${at(point.x)}" x2="${at(point.x)}" y1="${at(y(point.row.ci95[0]))}" y2="${at(y(point.row.ci95[1]))}"/>`)
    .join('');
  const dots = points
    .map(({ row, name, x: cx, y: cy, front: onFront, width: wide }, index) => {
      const interval = row.ci95 ? `, 95% interval ${round1(row.ci95[0])} to ${round1(row.ci95[1])}` : '';
      const tip = esc(`${row.label}: ${round1(row.score)}% of stores, ${axis.unit(row)}${interval}`);
      const tag = tags[index];
      const lead = tag?.lead ? `<line class="lead" x1="${at(cx)}" x2="${at(cx)}" y1="${at(tag.top < cy ? tag.bottom : cy + DOT)}" y2="${at(tag.top < cy ? cy - DOT : tag.top)}"/>` : '';
      const label = tag
        ? `${lead}<g class="tag"><rect x="${at(tag.left)}" y="${at(tag.top)}" width="${wide}" height="${TAG_H}" rx="4"/><use href="#${marks.id(row)}" x="${at(tag.left + 3)}" y="${at(tag.top + 2)}" width="14" height="14"/><text x="${at(tag.left + 21)}" y="${at(tag.top + 13)}">${esc(name)}</text></g>`
        : '';
      return `<g class="pt${onFront ? ' front' : ''}${row.ranked ? '' : ' open'}" data-m="${rows.indexOf(row) + 1}" tabindex="0" role="img" aria-label="${tip}" data-tip="${tip}"><circle cx="${at(cx)}" cy="${at(cy)}" r="${DOT}"/>${label}</g>`;
    })
    .join('');

  const summary = shown.map((row) => `${row.label} ${round1(row.score)}% at ${axis.unit(row)}`).join('; ');
  return `<svg class="${kind}" viewBox="0 0 ${width} ${height}" role="group" aria-label="${esc(`Stores passed against ${mode} per store for each model. ${summary}.`)}">
      <text class="axis" x="0" y="11">Stores passed</text>
      ${grid}
      ${whiskers}
      ${line}
      ${dots}
      <text class="axis" x="${at((frame.left + frame.right) / 2)}" y="${height - 6}" text-anchor="middle">${axis.title}</text>
    </svg>`;
}

/**
 * The plot, drawn against cost and against time, each in two sizes so the text stays readable on a phone.
 * Two radio buttons and CSS show one drawing at a time, so the switch works without a script. The table
 * follows the same buttons, so it gets the views that are drawn, each with the models on its frontier.
 */
function plot(rows, marks, esc) {
  const sizes = [
    { width: 514, height: 350, pad: { left: 40, right: 10, top: 24, bottom: 44 }, kind: 'wide', maxChars: 26 },
    { width: 340, height: 316, pad: { left: 36, right: 6, top: 26, bottom: 46 }, kind: 'narrow', maxChars: 15 },
  ];
  // A view is drawn when two models or more have its number. Its frontier runs from the lowest cost or time up.
  const views = Object.keys(AXES)
    .filter((mode) => rows.filter((row) => AXES[mode].of(row) > 0).length > 1)
    .map((mode) => ({ mode, front: frontier(rows, AXES[mode].of).sort((a, b) => AXES[mode].of(a) - AXES[mode].of(b) || a.score - b.score) }));
  if (views.length === 0) return { views, html: '' };
  const both = views.length > 1;
  const on = ({ mode }) => (both ? ` class="on-${mode}"` : '');
  const hollow = rows.some((row) => !row.ranked && (row.cost > 0 || row.seconds > 0)) ? '<span class="m-key open"><i></i>Score does not cover every store</span>' : '';
  // With no ranked model there is no frontier, and so no key for one.
  const key = views.some((view) => view.front.length > 0) ? `<span class="m-key"><i></i>${views.map((view) => `<span${on(view)}>Best score for the ${view.mode}</span>`).join('')}</span>` : '';
  const button = ({ mode }, index) => `<label><input class="vh" type="radio" name="m-x" value="${mode}"${index === 0 ? ' checked' : ''}><span>${capital(mode)}</span></label>`;
  const drawings = (view) => sizes.map((size) => chart(rows, marks, esc, view, size)).join('\n    ');
  const html = `<div class="m-plot">
    <div class="m-plot-head">
      <h3>${views.map((view) => `<span${on(view)}>Score against ${view.mode}</span>`).join('')}</h3>
      <div class="m-keys">${key}${hollow}</div>
      ${both ? `<div class="m-seg" role="radiogroup" aria-label="What the score is set against">${views.map(button).join('')}</div>` : ''}
    </div>
    ${views.map((view) => `<figure class="plot${both ? ` on-${view.mode}` : ''}">\n    ${drawings(view)}\n    </figure>`).join('\n    ')}
  </div>`;
  return { views, html };
}

/**
 * The table: one row per model, in numbers. The plot carries the picture, so the table has no bars. A model on
 * the frontier of the drawing that is showing carries a dot by its name.
 */
function leaderboard(rows, marks, esc, views) {
  const body = rows
    .map((row, index) => {
      const runs = row.runScores.length > 1 ? `Run by run: ${row.runScores.map((score) => `${round1(score)}%`).join(', ')}` : `${row.passed} of ${plural(row.graded, 'graded run')} passed`;
      const interval = row.ci95 ? `<small aria-hidden="true">${round1(row.ci95[0])}&ndash;${round1(row.ci95[1])}</small><span class="vh">, 95% interval ${round1(row.ci95[0])} to ${round1(row.ci95[1])}</span>` : '';
      const gap = row.ranked ? (row.open > 0 ? `${plural(row.open, 'run')} not graded` : '') : `${plural(row.ungraded, 'store')} not graded, so not ranked`;
      const onFront = views
        .filter((view) => view.front.includes(row))
        .map(({ mode }) => `<i class="lb-front${views.length > 1 ? ` on-${mode}` : ''}" data-tip="Best score for the ${mode}"><span class="vh">, best score for the ${mode}</span></i>`)
        .join('');
      // The mark for the frontier stays on the line of the name's last word.
      const words = esc(row.label).split(' ');
      const name = `${words.slice(0, -1).join(' ')} <span class="nw">${words.at(-1)}${onFront}</span>`.trim();
      // A narrow screen has no column headings, so there each number says what it is per, in as few letters as the headings use.
      const per = '<small>/store</small>';
      return `<div class="lb-row" role="row" data-m="${index + 1}">
      <span class="lb-rank" role="cell">${row.rank ?? '<span class="vh">not ranked</span>&ndash;'}</span>
      <span class="lb-model" role="cell">${marks.mark(row, 18)}<span><strong>${name}</strong><small>${esc(row.vendor)}</small>${gap ? `<span class="who agent">${gap}</span>` : ''}</span></span>
      <span class="lb-score" role="cell" tabindex="0" data-tip="${esc(runs)}"><b>${round1(row.score)}%</b>${interval}<span class="vh">. ${esc(runs)}</span></span>
      <span class="lb-num lb-cost" role="cell">${row.cost > 0 ? `${money(row.cost)}${per}` : 'n/a'}</span>
      <span class="lb-num lb-time" role="cell">${row.seconds > 0 ? `${Math.round(row.seconds)} s${per}` : 'n/a'}</span>
    </div>`;
    })
    .join('\n');
  const intervals = rows.some((row) => row.ci95) ? '<small>95% interval</small>' : '';
  return `<div class="lb" role="table" aria-label="Score, cost and time for each model">
    <div class="lb-row lb-head" role="row"><span role="columnheader"><span class="vh">Rank</span></span><span role="columnheader">Model</span><span class="lb-num" role="columnheader">Stores passed${intervals}</span><span class="lb-num" role="columnheader">$/store</span><span class="lb-num" role="columnheader">Time/store</span></div>
${body}
  </div>`;
}

function storeGrid(board, marks, esc, logo) {
  const { rows, runs } = board;
  const every = (site, test) => rows.every((row) => test(row.perTask[site]));
  // Stores every model passed in every run come first, then the stores that split the models, then the stores no
  // model passed. A store where a model has no graded run says nothing about all of them, so those come last.
  const group = (site) => (!every(site, (cell) => cell.graded > 0) ? 3 : every(site, (cell) => cell.passed === cell.graded) ? 0 : every(site, (cell) => cell.passed === 0) ? 2 : 1);
  const passes = (site) => rows.reduce((sum, row) => sum + row.perTask[site].passed, 0);
  const sites = [...board.tasks].sort((a, b) => group(a) - group(b) || passes(b) - passes(a) || a.localeCompare(b));
  const gap = (site, index) => (index > 0 && group(site) !== group(sites[index - 1]) ? ' g-gap' : '');
  const count = (which) => sites.filter((site) => group(site) === which).length;
  const one = rows.length === 1;
  const summary = [
    [count(0), one ? 'passed in every run' : 'every model passed'],
    [count(1), one ? 'passed in some runs' : runs === 1 ? 'split the models' : 'split the models or their runs'],
    [count(2), one ? 'not passed' : 'no model passed'],
    [count(3), one ? 'not graded' : 'not graded for every model'],
  ]
    .filter(([stores]) => stores > 0)
    .map(([stores, what]) => `<span><b>${stores}</b> ${what}</span>`)
    .join('');
  // A logo is as wide as the narrowest column, so the columns can share a narrow card.
  const head = sites.map((site, index) => `<span class="g-site${gap(site, index)}" role="columnheader" data-tip="${esc(site)}">${logo(site, 18)}<span class="vh">${esc(site)}</span></span>`).join('');
  // A cell is filled from the bottom by the share of its runs that passed, so it reads without its colour.
  const filled = (share, extra = '') => `<i class="g-cell ${share === 1 ? 'full' : share === 0 ? 'zero' : 'part'}${extra}" style="--pass:${share.toFixed(3)}"`;
  const body = rows
    .map((row, at) => {
      const cells = sites
        .map((site, index) => {
          const cell = row.perTask[site];
          if (cell.graded === 0) return `<i class="g-cell none${gap(site, index)}" role="cell" data-tip="${esc(`${site}: not graded`)}"><span class="vh">not graded</span></i>`;
          return `${filled(cell.passed / cell.graded, gap(site, index))} role="cell" data-tip="${esc(`${site}: ${cell.passed} of ${plural(cell.graded, 'run')} passed`)}"><span class="vh">${cell.passed} of ${cell.graded}</span></i>`;
        })
        .join('');
      return `<div class="g-row" role="row" data-m="${at + 1}"><span class="g-name" role="rowheader">${marks.mark(row, 16)}<span>${esc(row.label)}</span></span>${cells}</div>`;
    })
    .join('\n');
  const keys = runs === 1 ? [[1, 'Passed'], [0, 'Did not pass']] : [[1, 'Passed every run'], [0.5, 'Passed some runs, filled by their share'], [0, 'Passed none']];
  const open = rows.some((row) => row.ungraded > 0) ? '<li><i class="g-cell none"></i>Not graded</li>' : '';
  return `<div class="g-head-row"><h3 class="g-title">Which model passed which store</h3><p class="g-sum">${summary}</p></div>
  <div class="g-wrap"><div class="scroll g-scroll"><div class="g-grid" role="table" aria-label="Runs passed by each model at each store" style="--g-n:${sites.length};--g-breaks:${sites.filter((site, index) => gap(site, index)).length}">
    <div class="g-row g-head" role="row"><span class="g-name" role="columnheader">Store</span>${head}</div>
${body}
  </div></div></div>
  <ul class="legend g-legend">${keys.map(([share, text]) => `<li>${filled(share)}></i>${text}</li>`).join('')}${open}</ul>`;
}

/** Returns the section's HTML, or an empty string when there is no board to show. */
/** When the runs of a board were made: one day, or the first day to the last. */
function datesOf(rows) {
  const started = rows.map((row) => row.started).filter(Boolean).sort()[0];
  const ended = rows.map((row) => row.ended).filter(Boolean).sort().at(-1);
  if (!started || !ended) return '';
  return day(started) === day(ended) ? day(started) : `${day(started)} to ${day(ended)}`;
}

/** What the board covers, in the few words that stand over it. */
const coverage = ({ rows, runs, tasks }) =>
  [plural(rows.length, 'model'), plural(tasks.length, 'store'), `${runs === 1 ? 'one run' : `${runs} runs`} per store`, datesOf(rows)].filter(Boolean);

/**
 * What the rows say together, as the sentences that follow the lead: how far apart the scores are, how far
 * apart the costs, and which rows are not ranked. `name` writes a model's name for the place the sentences go to.
 */
function findings(rows, name) {
  // Scores compare only when they cover the same stores, so the findings are read from the ranked rows.
  const ranked = rows.filter((row) => row.ranked);
  const unranked = rows.filter((row) => !row.ranked);
  const scores = ranked.map((row) => row.score);
  const overlap = ranked.every((row) => row.ci95) && Math.max(...ranked.map((row) => row.ci95[0])) <= Math.min(...ranked.map((row) => row.ci95[1]));
  const range = Math.max(...scores) - Math.min(...scores);
  const within = range === 0 ? ' The models all have the same score.' : ` The scores sit within ${points(Math.max(range, 0.1))} of each other${overlap ? ', and their 95% intervals overlap' : ''}.`;
  const close = ranked.length > 1 ? within : '';
  const costs = ranked.map((row) => row.cost).filter((cost) => cost > 0);
  const spread = costs.length > 1 ? Math.round(Math.max(...costs) / Math.min(...costs)) : 0;
  const price = spread > 1 ? ` The cost per store differs ${spread}-fold.` : '';
  const held = unranked.length
    ? ` ${list(unranked.map(name))} ${unranked.length === 1 ? 'is listed last without a rank: its score does' : 'are listed last without a rank: their scores do'} not cover every store.`
    : '';
  return { ranked, scores, text: `${close}${price}${held}` };
}

/** What stands first under the heading, on the page and in the README. */
const lead = (browser, found) =>
  `Here the browser stays the same and the model changes. Every model drove the same agent, with the same prompt, tools and limits, through ${browser}.${found}`;

/** How the numbers were measured: a name and what to know about it, in plain sentences. */
function measured(board, { ranked, scores }) {
  const { runs, tasks } = board;
  const tries = runs * tasks.length;
  const rate = board.rateDate ? ` at list prices read on ${day(board.rateDate)}` : '';
  const shared = new Set(scores).size < scores.length ? ` Models on the same score share a rank${ranked.every((row) => row.cost > 0) ? ' and are listed by cost, lowest first' : ''}.` : '';
  return [
    ['Score', `${runs === 1 ? 'The share of stores passed in one run, so a single try decides each store.' : `The share of stores passed, averaged over the ${runs} runs.`}${shared}`],
    ['Interval', runs === 1 ? '95%, over stores.' : `95%, over stores, so ${tries} runs are not read as ${tries} independent tries.`],
    ['Cost', `Model tokens${rate}, with cached and uncached input priced apart. Browser time is not in it.`],
    ['Time', 'From the agent getting the task to its answer.'],
    ['What counts', 'Failed runs count in score, cost and time. Runs the harness could not grade are left out.'],
  ];
}

/** Why the board's run rows are not in the repository, on the page and in the README. */
const ROWS_NOTE = 'Its run rows and recordings are not: these runs gave the stores shopper details they can verify.';

export function modelsSection(file, { esc, logo, sessionConfig, vendorIcon, repoUrl }) {
  if (!file) return '';
  const board = readBoard(file);
  const { rows } = board;
  if (rows.length === 0) return '';
  const browser = browserOf(rows, sessionConfig);
  const marks = vendorMarks(rows, vendorIcon, esc);
  const meta = coverage(board).map((fact) => `<span>${fact}</span>`).join('');
  const found = findings(rows, (row) => esc(row.label));
  const settings = browser.paths.length ? `The session settings are in ${list(browser.paths.map((path) => `<code>${esc(path)}</code>`))}.` : '';
  const method = [
    ...measured(board, found),
    ['Data', `${settings} <a href="${esc(repoUrl)}/tree/main/results/published/models">The table behind this section is in the repository.</a> ${ROWS_NOTE}`.trim()],
  ];
  const drawn = plot(rows, marks, esc);
  return `<section id="models" class="panel">
  ${marks.defs}
  <div class="panel-head"><p class="eyebrow">${meta}</p><h2>Same browser, ${inWords(rows.length)} ${rows.length === 1 ? 'model' : 'models'}: who finishes checkout, and at what cost?</h2><p>${lead(browser.name, found.text)}</p></div>
  <div class="m-card">
  ${picks(rows, marks, esc)}
  <div class="m-main${drawn.html ? '' : ' m-solo'}">
  ${drawn.html}
  ${leaderboard(rows, marks, esc, drawn.views)}
  </div>
  </div>
  ${storeGrid(board, marks, esc, logo)}
  <details class="m-method" open><summary>How this was measured</summary><dl>${method.map(([term, text]) => `<div><dt>${term}</dt><dd>${text}</dd></div>`).join('')}</dl></details>
</section>`;
}


/** A cell of a Markdown table. A bar in a name would end the cell. */
const mdCell = (text) => text.replace(/\|/g, '\\|');
/** A name, or a number with its unit, stays on one line. A table too wide for its place then wraps the names of its columns. */
const unbroken = (text) => text.replace(/ /g, '&nbsp;');

/**
 * The board as the README shows it, in the words of the page: the heading, what was held still, the table, and
 * how the numbers were measured. Empty when there is no board row to show.
 *
 * `page` is the address of the Models section on the results page and `folder` the board's folder in the
 * repository.
 */
export function readmeModels(file, { sessionConfig, page, folder }) {
  if (!file) return '';
  const board = readBoard(file);
  const { rows } = board;
  if (rows.length === 0) return '';
  const browser = browserOf(rows, sessionConfig);
  const found = findings(rows, (row) => row.label);
  const intervals = rows.some((row) => row.ci95);
  const head = ['Rank', 'Model', 'Score', ...(intervals ? ['95% interval'] : []), 'Runs passed', 'Cost/store', 'Time/store'];
  const lines = rows.map((row) => {
    const gap = row.ranked ? (row.open > 0 ? ` (${plural(row.open, 'run')} not graded)` : '') : ' (not ranked)';
    return [
      String(row.rank ?? ''),
      `${unbroken(mdCell(row.label))}${gap}`,
      `${round1(row.score)}%`,
      ...(intervals ? [row.ci95 ? unbroken(`${round1(row.ci95[0])} to ${round1(row.ci95[1])}`) : ''] : []),
      unbroken(`${row.passed} of ${row.graded}`),
      row.cost > 0 ? money(row.cost) : 'n/a',
      row.seconds > 0 ? unbroken(`${Math.round(row.seconds)} s`) : 'n/a',
    ];
  });
  const table = [head, head.map((_, column) => (column === 1 ? ':---' : ':---:')), ...lines].map((line) => `| ${line.join(' | ')} |`).join('\n');
  const settings = browser.paths.length ? `The session settings are in ${list(browser.paths.map((path) => `[\`${path}\`](${path})`))}. ` : '';
  const facts = [...measured(board, found), ['Data', `${settings}The table behind this board is in [\`${folder}\`](${folder}). ${ROWS_NOTE}`]];
  return [
    `### Same browser, ${inWords(rows.length)} ${rows.length === 1 ? 'model' : 'models'}`,
    '',
    lead(browser.name, found.text),
    '',
    table,
    '',
    `${capital(coverage(board).join(', '))}. The plot of score against cost and time, and the grid of which model passed which store, are on the [results page](${page}).`,
    '',
    '<details>',
    '<summary>How this was measured</summary>',
    '',
    ...facts.map(([term, text]) => `- **${term}.** ${text}`),
    '',
    '</details>',
  ].join('\n');
}
