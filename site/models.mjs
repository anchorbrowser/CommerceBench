// The "Models" section: the browser held still, the model changed. It is drawn from
// results/published/models/board.json, the file the board command writes, and it is left
// out of the page when that file is not there.

const X_TICKS = [0.001, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50];
const round1 = (value) => (Math.round(value * 10) / 10).toFixed(1).replace(/\.0$/, '');
const money = (value) => `$${value < 0.1 ? value.toFixed(3) : value.toFixed(2)}`;
const tickMoney = (value) => `$${value < 0.01 ? value.toFixed(3) : value < 1 ? value.toFixed(2) : value}`;
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
const day = (iso) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

const WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
const inWords = (count) => WORDS[count] ?? String(count);

function scatter(rows, esc, { width, height, pad, kind }) {
  const priced = rows.filter((row) => row.cost_per_task_usd > 0 && row.score !== null);
  if (priced.length < 2) return '';
  const low = Math.min(...priced.map((row) => row.ci95?.[0] ?? row.score));
  const high = Math.max(...priced.map((row) => row.ci95?.[1] ?? row.score));
  const y0 = Math.max(0, Math.floor((low - 3) / 10) * 10);
  const y1 = Math.min(100, Math.ceil((high + 3) / 10) * 10);
  const x0 = Math.log10(Math.min(...priced.map((row) => row.cost_per_task_usd))) - 0.22;
  const x1 = Math.log10(Math.max(...priced.map((row) => row.cost_per_task_usd))) + 0.22;
  const x = (cost) => pad.left + ((Math.log10(cost) - x0) / (x1 - x0)) * (width - pad.left - pad.right);
  const y = (score) => height - pad.bottom - ((score - y0) / (y1 - y0)) * (height - pad.top - pad.bottom);

  const yTicks = [];
  for (let tick = y0; tick <= y1; tick += 10) yTicks.push(tick);
  const xTicks = X_TICKS.filter((tick) => Math.log10(tick) >= x0 && Math.log10(tick) <= x1);
  const grid = [
    ...yTicks.map((tick) => `<line class="grid" x1="${pad.left}" x2="${width - pad.right}" y1="${y(tick).toFixed(1)}" y2="${y(tick).toFixed(1)}"/><text class="tick" x="${pad.left - 9}" y="${(y(tick) + 4).toFixed(1)}" text-anchor="end">${tick}%</text>`),
    ...xTicks.map((tick) => `<line class="grid" x1="${x(tick).toFixed(1)}" x2="${x(tick).toFixed(1)}" y1="${pad.top}" y2="${height - pad.bottom}"/><text class="tick" x="${x(tick).toFixed(1)}" y="${height - pad.bottom + 18}" text-anchor="middle">${tickMoney(tick)}</text>`),
  ].join('');

  // Dots carry the number of their row in the table beside the plot. Names inside a plot this
  // tight would sit on top of each other.
  const marks = priced
    .map((row) => {
      const cx = x(row.cost_per_task_usd).toFixed(1);
      const cy = y(row.score).toFixed(1);
      const interval = row.ci95 ? `, 95% interval ${round1(row.ci95[0])} to ${round1(row.ci95[1])}` : '';
      const tip = `${row.label}: ${round1(row.score)}% of stores, ${money(row.cost_per_task_usd)} per store${interval}`;
      const whisker = row.ci95 ? `<line class="whisker" x1="${cx}" x2="${cx}" y1="${y(row.ci95[0]).toFixed(1)}" y2="${y(row.ci95[1]).toFixed(1)}"/>` : '';
      return `<g class="point${row.complete ? '' : ' open'}" tabindex="0" data-tip="${esc(tip)}">${whisker}<circle cx="${cx}" cy="${cy}" r="10"/><text x="${cx}" y="${cy}" dy="4.2" text-anchor="middle">${rows.indexOf(row) + 1}</text></g>`;
    })
    .join('');

  const summary = priced.map((row) => `${row.label} ${round1(row.score)}% at ${money(row.cost_per_task_usd)} per store`).join('; ');
  return `<svg class="${kind}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(`Stores passed against cost per store for each model. ${summary}.`)}">
      ${grid}
      <text class="axis" x="${((pad.left + width - pad.right) / 2).toFixed(1)}" y="${height - 10}" text-anchor="middle">Cost per store in model tokens, log scale</text>
      <text class="axis" x="14" y="${((pad.top + height - pad.bottom) / 2).toFixed(1)}" text-anchor="middle" transform="rotate(-90 14 ${((pad.top + height - pad.bottom) / 2).toFixed(1)})">Stores passed</text>
      ${marks}
    </svg>`;
}

/** Two drawings of the same plot, so the text stays readable on a phone. CSS shows one of them. */
function plot(rows, esc) {
  const wide = scatter(rows, esc, { width: 500, height: 468, pad: { left: 48, right: 14, top: 16, bottom: 52 }, kind: 'wide' });
  if (!wide) return '';
  const narrow = scatter(rows, esc, { width: 360, height: 340, pad: { left: 46, right: 12, top: 14, bottom: 52 }, kind: 'narrow' });
  return `<figure class="plot">
    ${wide}
    ${narrow}
    <figcaption>Each numbered dot is a model in the table. The line through it is the 95% interval of its score. Further left is cheaper, higher is better.</figcaption>
  </figure>`;
}

function modelRows(rows, esc) {
  const body = rows
    .map((row) => {
      const interval = row.ci95 ? `<small>${round1(row.ci95[0])} to ${round1(row.ci95[1])}</small>` : '';
      const runs = row.per_run_scores.filter((score) => score !== null);
      const tip = runs.length > 1 ? `Run by run: ${runs.map((score) => `${round1(score)}%`).join(', ')}` : `${row.passed} of ${row.graded} graded runs passed`;
      const whisker = row.ci95 ? `<i class="m-ci" style="left:${row.ci95[0]}%;width:${(row.ci95[1] - row.ci95[0]).toFixed(2)}%"></i>` : '';
      const gaps = row.complete ? '' : `<span class="m-gap">${plural(row.excluded_harness_errors + row.missing, 'run')} not graded yet</span>`;
      return `<div class="m-row" role="row">
      <div class="m-name" role="cell"><i class="m-n" aria-hidden="true">${rows.indexOf(row) + 1}</i><span><strong>${esc(row.label)}</strong><small>${esc(row.vendor ?? '')}</small>${gaps}</span></div>
      <div class="m-score" role="cell"><b>${round1(row.score)}%</b>${interval}</div>
      <div class="m-bar" role="cell" tabindex="0" data-tip="${esc(tip)}"><i class="m-fill" style="width:${row.score}%"></i>${whisker}</div>
      <div class="m-num" role="cell"><b>${row.cost_per_task_usd === null ? 'n/a' : money(row.cost_per_task_usd)}</b><small>per store</small></div>
      <div class="m-num" role="cell"><b>${row.duration_s ? `${Math.round(row.duration_s.mean)} s` : 'n/a'}</b><small>per store</small></div>
    </div>`;
    })
    .join('\n');
  return `<div class="m-rows" role="table" aria-label="Score, cost and time for each model">
    <div class="m-row m-head" role="row"><span role="columnheader">Model</span><span role="columnheader">Stores passed</span><span role="columnheader">95% interval</span><span role="columnheader">Cost per store</span><span role="columnheader">Time per store</span></div>
${body}
  </div>`;
}

function storeGrid(board, rows, esc, logo) {
  const passes = (site) => rows.reduce((sum, row) => sum + (row.per_task[site]?.passed ?? 0), 0);
  const sites = [...board.tasks].sort((a, b) => passes(b) - passes(a) || a.localeCompare(b));
  const head = sites.map((site) => `<span class="g-site" role="columnheader" data-tip="${esc(site)}">${logo(site, 20)}<span class="vh">${esc(site)}</span></span>`).join('');
  const body = rows
    .map((row) => {
      const cells = sites
        .map((site) => {
          const cell = row.per_task[site];
          if (!cell || cell.graded === 0) return `<i class="g-cell none" role="cell" data-tip="${esc(`${site}: not graded yet`)}"></i>`;
          const level = cell.passed === 0 ? 'p0' : cell.passed === cell.graded ? 'p3' : cell.passed * 2 >= cell.graded ? 'p2' : 'p1';
          return `<i class="g-cell ${level}" role="cell" data-tip="${esc(`${site}: ${cell.passed} of ${plural(cell.graded, 'run')} passed`)}"><span class="vh">${cell.passed} of ${cell.graded}</span></i>`;
        })
        .join('');
      return `<div class="g-row" role="row"><span class="g-name" role="rowheader">${esc(row.label)}</span>${cells}</div>`;
    })
    .join('\n');
  return `<div class="g-scroll"><div class="g-grid" role="table" aria-label="Runs passed by each model at each store" style="--sites:${sites.length}">
    <div class="g-row g-head" role="row"><span class="g-name" role="columnheader">Store</span>${head}</div>
${body}
  </div></div>
  <ul class="legend g-legend"><li><i class="g-cell p3"></i>Passed every run</li><li><i class="g-cell p2"></i>Passed half or more</li><li><i class="g-cell p1"></i>Passed fewer</li><li><i class="g-cell p0"></i>Passed none</li></ul>`;
}

/** Returns the section's HTML, or an empty string when there is no board to show. */
export function modelsSection(board, { esc, logo }) {
  const rows = (board?.rows ?? []).filter((row) => row.score !== null);
  if (rows.length === 0) return '';
  const runs = board.runs;
  const started = rows.map((row) => row.first_run_at).filter(Boolean).sort()[0];
  const ended = rows.map((row) => row.last_run_at).filter(Boolean).sort().at(-1);
  const dates = started && ended ? (day(started) === day(ended) ? ` on ${day(started)}` : `, ${day(started)} to ${day(ended)}`) : '';
  const costs = rows.map((row) => row.cost_per_task_usd).filter((cost) => cost > 0);
  const spread = costs.length > 1 ? Math.round(Math.max(...costs) / Math.min(...costs)) : 0;
  const scores = rows.map((row) => row.score);
  const gap = round1(Math.max(...scores) - Math.min(...scores));
  const finding = spread > 1 ? ` The scores sit within ${gap} points of each other. The cost per store differs ${spread}-fold.` : '';
  const rate = board.rate_card ? ` at list prices read on ${day(`${board.rate_card.date}T00:00:00Z`)}` : '';
  // The board names the session settings files its runs used. The text about the browser follows them.
  const configs = [...new Set(rows.flatMap((row) => row.browser_configs ?? []))].sort();
  const onMac = configs.length > 0 && configs.every((config) => config.startsWith('mac'));
  const browser = onMac ? 'the same Anchor session on Mac hardware' : 'the same Anchor browser session';
  const settings = configs.length ? ` The session settings are in ${configs.map((config) => `<code>configs/anchor/${esc(config)}</code>`).join(' and ')}.` : '';
  return `<section id="models" class="panel">
  <div class="panel-head"><h2>Same browser, ${inWords(rows.length)} models: who finishes checkout, and at what cost?</h2><p>Here the browser stays the same and the model changes. Every model drove the same agent, with the same prompt, tools and limits, through ${browser}: ${plural(runs, 'run')} per store${dates}.${finding}</p></div>
  <div class="m-wrap">
  ${plot(rows, esc)}
  ${modelRows(rows, esc)}
  </div>
  <h3 class="g-title">Store by store, model by model</h3>
  ${storeGrid(board, rows, esc, logo)}
  <p class="m-note">Score is the share of stores passed, averaged over the runs. The interval is over stores, so ${runs * board.tasks.length} runs are not read as ${runs * board.tasks.length} independent tries. Cost is model tokens${rate}, with cached and uncached input priced apart; browser time is not in it. Time runs from the agent getting the task to its answer. Failed runs count in all three.${settings} <a href="https://github.com/anchorbrowser/commerce-bench/tree/main/results/published/models">The table behind this section is in the repository.</a></p>
</section>`;
}
