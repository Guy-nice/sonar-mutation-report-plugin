import { fmtDate, fmtDuration, fmtInt, fmtPct, fmtPts } from '../format';
import { BANDS, bandLabel, bandOf, gateScoreText, gateStatus, hasBefore, isFailing, isOpen, isPassing, lastUpdated, mean, scoreAxis, scoreChanges, spreadLabels, timeTicks, wasPassing, type Adoption, type Band, type Distribution, type GateStatus, type ProjectSummary } from '../model';
import type { PrResult, ScorePoint } from '../types';
import { h, svg, type Child } from './dom';

/** Title and subtitle, the same on every page. `facts` are extra subtitle parts, e.g. "5 of 6 projects use mutation". */
export function pageHeader(title: string, prs: PrResult[], ...facts: string[]): HTMLElement[] {
  const updated = lastUpdated(prs.filter((r) => r.hasData));
  const parts = ['Mutation Score Dashboard', ...(updated ? [`Last updated: ${updated}`] : []), ...facts];
  return [h('h1', {}, title), h('p', { class: 'md-sub' }, parts.join(' \u2022 '))];
}

export const DISTRIBUTION_TITLE = 'Mutant Distribution (last 30 days)';

const kids = (c: Child | Child[]): Child[] => (Array.isArray(c) ? c : [c]);

export function tile(name: string, label: string, value: Child | Child[], sub: Child | Child[], valueClass = ''): HTMLElement {
  return h('div', { class: 'md-kpi', 'data-tile': name },
    h('div', { class: 'l' }, label), h('div', { class: `v ${valueClass}` }, ...kids(value)), h('div', { class: 's' }, ...kids(sub)));
}

/** "52% -> 64%" with the after value colored by its direction, or "-" when no PR carries both scores. */
function improvementTile(prs: PrResult[]): HTMLElement {
  const both = prs.filter(hasBefore);
  const before = mean(both.map((r) => r.scoreBefore as number));
  const after = mean(both.map((r) => r.score as number));
  if (before === null || after === null) {
    return tile('improvement', 'Score before → after agent', '-', 'needs PRs from an agent that reports the first score');
  }
  return tile('improvement', 'Score before → after agent',
    [fmtPct(before, 0), h('span', { class: 'md-arrow' }, '→'), h('span', { class: after >= before ? 'md-pass' : 'md-fail' }, fmtPct(after, 0))],
    [h('span', { class: after >= before ? 'md-pass' : 'md-fail' }, `${fmtPts(after - before)} pts`), ` average over ${both.length} PRs`]);
}

/** Time of the agent runs. Only PRs that report a duration count; the sub line says how many. */
function durationTile(prs: PrResult[]): HTMLElement {
  const timed = prs.filter((r) => r.hasData && r.durationSec !== null).map((r) => r.durationSec as number);
  const total = timed.reduce((a, v) => a + v, 0);
  const avg = mean(timed);
  return tile('duration', 'Time to test and fix', timed.length ? fmtDuration(total) : '-',
    timed.length ? `average ${fmtDuration(avg)} per PR (${timed.length} PRs)` : 'needs PRs from an agent that reports its run time');
}

/** The four tiles on the overview and on every project page. `prs` are the PRs in the 30 day window. */
export function summaryTiles(prs: PrResult[], now: Date): HTMLElement {
  const scored = prs.filter((r) => r.hasData && r.score !== null);
  const passing = scored.filter(isPassing).length;
  const failing = prs.filter((r) => isFailing(r) && isOpen(r, now)).length;
  const withBefore = scored.filter(hasBefore);
  // "was" only when every scored PR has a first score: otherwise the two fractions would not compare.
  const was = withBefore.length === scored.length && scored.length > 0 ? ` (was ${withBefore.filter(wasPassing).length} / ${scored.length})` : '';
  return h('div', { class: 'md-kpis' },
    improvementTile(prs),
    tile('failingOpen', 'Open PRs failing now', String(failing), 'below the threshold', failing ? 'md-fail' : ''),
    tile('passRate', 'PR pass rate', fmtPct(scored.length ? (passing / scored.length) * 100 : null, 0), `${passing} / ${scored.length} PRs${was}`),
    durationTile(prs));
}

export interface PairRow {
  label: string;
  /** Score before the agent; null when not reported. */
  before: number | null;
  after: number;
  /** Threshold mark, in percent. */
  tick: number;
  key?: string;
}

/** Two bars per row: the first run in grey, the final result in its score-band color. */
export function pairedBarChart(rows: PairRow[], emptyText: string): HTMLElement {
  if (rows.length === 0) return h('p', { class: 'md-empty' }, emptyText);
  const clamp = (n: number) => Math.max(0, Math.min(100, n));
  const track = (kind: string, pct: number | null, tick: number) => h('span', { class: `md-track ${kind}` },
    pct === null ? null : h('i', { class: `md-fill ${kind === 'after' ? bandOf(pct) ?? '' : ''}`, style: `width:${clamp(pct)}%` }),
    h('b', { class: 'md-tick', style: `left:${clamp(tick)}%` }));
  return h('div', {},
    h('div', { class: 'md-pair' }, ...rows.map((r) =>
      h('div', { class: 'md-pr', 'data-bar': r.key ?? r.label },
        h('span', { class: 'n', title: r.label }, r.label),
        h('div', { class: 'tr' }, track('before', r.before, r.tick), track('after', r.after, r.tick)),
        h('span', { class: 'p' }, h('span', { class: 'was' }, r.before === null ? '-' : fmtPct(r.before, 0)), ' → ', fmtPct(r.after, 0))))),
    h('div', { class: 'md-key' },
      h('span', {}, h('i', { class: 'before' }), 'Before agent'), h('span', {}, h('i', { class: 'after' }), 'After agent'),
      h('span', {}, h('b', {}), 'Threshold')));
}

/** Is the project's Sonar quality gate set to check mutation? Unknown (not readable) is "-", never "Not gated". */
export function gatedCell(s: ProjectSummary): HTMLElement {
  const st = gateStatus(s);
  if (st === 'unknown') return h('span', { class: 'md-muted', title: 'The quality gate of this project could not be read' }, '-');
  const name = s.gate?.name ?? '';
  return st === 'not-gated'
    ? h('span', { class: 'md-muted', title: `Quality gate "${name}" has no mutation condition` }, 'Not gated')
    : h('span', { class: 'b', title: `Quality gate "${name}"` }, 'Gated');
}

/** The lowest score the gate accepts, per condition. */
export function gateScoreCell(s: ProjectSummary): HTMLElement {
  const text = gateScoreText(s.gate);
  return text === null ? h('span', { class: 'md-muted' }, '-') : h('span', { title: `Quality gate "${s.gate?.name ?? ''}": the gate fails below these scores` }, text);
}

/**
 * The gate's mutation conditions against the last pull request with mutation data. Bold coloured text, not a pill: the
 * Status column next to it is a pill (the score band), and the two must not look alike.
 */
export function gateResultCell(st: GateStatus): HTMLElement {
  switch (st) {
    case 'pass': return h('span', { class: 'md-gate' }, h('span', { class: 'b ok' }, 'Pass'));
    case 'fail': return h('span', { class: 'md-gate' }, h('span', { class: 'b bad' }, 'Fail'));
    case 'no-data': return h('span', { class: 'md-muted', title: 'The last pull request has no score for the gate condition' }, 'No data');
    default: return h('span', { class: 'md-muted' }, '-');
  }
}

/** Signed point change with an arrow, green up and red down; "-" when unknown. */
export function changeCell(pts: number | null): HTMLElement {
  if (pts === null) return h('span', { class: 'md-muted' }, '-');
  return h('span', { class: pts >= 0 ? 'md-up' : 'md-dn' }, `${pts >= 0 ? '▲' : '▼'} ${fmtPts(pts)}`);
}

export function card(title: string, name: string, ...children: Child[]): HTMLElement {
  return h('section', { class: 'md-card', 'data-card': name }, h('h2', {}, title), ...children);
}

export interface BarRow {
  label: string;
  pct: number;
  /** Threshold mark, in percent. */
  tick?: number;
  key?: string;
}

/** Horizontal bars; each bar is colored by the score band of its value. */
export function barChart(rows: BarRow[], emptyText: string): HTMLElement {
  if (rows.length === 0) return h('p', { class: 'md-empty' }, emptyText);
  return h('div', { class: 'md-hbars' }, ...rows.map((r) =>
    h('div', { class: 'md-hbar', 'data-bar': r.key ?? r.label },
      h('span', { class: 'n', title: r.label }, r.label),
      h('span', { class: 'md-track' },
        h('i', { class: `md-fill ${bandOf(r.pct) ?? ''}`, style: `width:${Math.max(0, Math.min(100, r.pct))}%` }),
        r.tick === undefined ? null : h('b', { class: 'md-tick', style: `left:${Math.max(0, Math.min(100, r.tick))}%` })),
      h('span', { class: 'p' }, fmtPct(r.pct, 0)))));
}

export function distributionCard(title: string, d: Distribution, emptyText = 'No mutants analyzed yet.'): HTMLElement {
  if (d.killed + d.alive === 0) return card(title, 'distribution', h('p', { class: 'md-empty' }, emptyText));
  const killed = d.killedPct as number;
  const alive = 100 - killed;
  return card(title, 'distribution',
    h('div', { class: 'md-dist' },
      h('div', {}, h('div', { class: 'big ok', 'data-part': 'killed' }, fmtInt(d.killed)), h('div', { class: 'cap' }, 'Killed mutants')),
      h('div', {}, h('div', { class: 'big bad', 'data-part': 'alive' }, fmtInt(d.alive)),
        h('div', { class: 'cap' }, `Alive mutants (${fmtInt(d.survived)} survived, ${fmtInt(d.noCoverage)} no coverage)`))),
    h('div', { class: 'md-split' }, h('i', { class: 'ok', style: `width:${killed}%` }), h('i', { class: 'bad', style: `width:${alive}%` })),
    h('div', { class: 'md-splitcap' }, h('span', {}, `${killed.toFixed(0)}% killed`), h('span', {}, `${alive.toFixed(0)}% alive`)),
    d.other > 0 ? h('p', { class: 'md-note2' }, `${fmtInt(d.other)} more timed out, hit a memory error or have unknown status (not in the bar).`) : null);
}

/** Labels on the line: every change of the score when there are few, else the first and the last one. */
const MAX_LINE_LABELS = 8;

/** Space kept between two score labels, in pixels. */
const LABEL_GAP = 4;

/**
 * Hides the score labels that would print on top of another one. The chart is as wide as its card, so how close two
 * labels are is only known after layout: this reads the real positions (`spreadLabels` decides which label stays; the
 * last label, the score now, always stays). Does nothing before layout, when every box is empty.
 */
export function hideCollidingLabels(root: Element): void {
  const labels = [...root.querySelectorAll<SVGElement>('text.val')];
  for (const l of labels) l.style.display = '';
  const boxes = labels.map((l) => l.getBoundingClientRect());
  if (boxes.every((b) => b.width === 0)) return;
  const keep = new Set(spreadLabels(boxes.map((b) => b.left + b.width / 2), labels.map((_, i) => i), Math.max(...boxes.map((b) => b.width)) + LABEL_GAP));
  labels.forEach((l, i) => { if (!keep.has(i)) l.style.display = 'none'; });
}

/**
 * The `mutation_score` of a branch over its analyses, as one line: the score a merged pull request left there.
 * A dot marks each analysis where the score changed. `points` is null when the history cannot be read and
 * 'loading' while it is read. `branch` is undefined for the main branch.
 */
export function scoreLineCard(points: ScorePoint[] | null | 'loading', branch?: string): HTMLElement {
  const title = `Mutation score over time: ${branch ? `branch ${branch}` : 'main branch'}`;
  const note = h('p', { class: 'md-note2' },
    'The score of the branch at each analysis that Sonar keeps (measure mutation_score); the line is not limited to the last 30 days. '
    + 'The score counts the files in the mutation report of that analysis: the whole repository only when the run mutated all of it. '
    + 'A pull request changes it only after the merge, when the branch is analyzed again. '
    + 'The vertical axis fits the scores shown, so read its labels. Dates are UTC, as on the other pages of this dashboard.');
  if (points === 'loading') return card(title, 'line', h('p', { class: 'md-empty', 'data-line': 'loading' }, 'Loading the score history...'), note);
  if (points === null) return card(title, 'line', h('p', { class: 'md-empty' }, 'The score history of this branch cannot be read.'), note);
  if (points.length === 0) return card(title, 'line', h('p', { class: 'md-empty' }, 'This branch has no analysis with a mutation score yet.'),
    h('p', { class: 'md-muted', 'data-line': 'why-empty' }, 'The score comes from a mutation run that is published with its report on this branch. Pull request runs do not give the branch a score; a CI scan of the branch that passes the report, or a full run, does.'), note);

  const H = 170, TOP = 22, BOTTOM = 26;
  const times = points.map((p) => new Date(p.date).getTime());
  const first = times[0], end = times[times.length - 1];
  // x is a share of the chart width and y is in pixels: the chart fills its card at any width and the text keeps its size.
  const xAt = (time: number) => (end > first ? ((time - first) / (end - first)) * 100 : 50);
  const pct = (share: number) => `${share.toFixed(2)}%`;
  const axis = scoreAxis(points);
  const y = (score: number) => TOP + (1 - (Math.max(axis.min, Math.min(axis.max, score)) - axis.min) / (axis.max - axis.min)) * (H - TOP - BOTTOM);
  const ticks = timeTicks(first, end).map((time) => ({ x: xAt(time), label: fmtDate(new Date(time).toISOString()) }));
  // A short history gives the same date more than once: each date is written one time.
  const dates = ticks.filter((t, i) => i === 0
    || (i === ticks.length - 1 ? t.label !== ticks[0].label : t.label !== ticks[i - 1].label && t.label !== ticks[ticks.length - 1].label));
  const changes = scoreChanges(points);
  const labelled = changes.length <= MAX_LINE_LABELS ? changes : [changes[0], changes[changes.length - 1]];
  const last = points[points.length - 1];
  const since = points[changes[changes.length - 1]];
  const previous = changes.length > 1 ? points[changes[changes.length - 2]] : null;

  const el = card(title, 'line',
    h('p', { class: 'md-line-now', 'data-line': 'now' },
      h('b', {}, fmtPct(last.score)), ` since ${fmtDate(since.date)}`,
      previous ? h('span', { class: 'md-muted' }, ` (previous score: ${fmtPct(previous.score)})`) : null),
    h('div', { class: 'md-line' }, svg('svg', { height: H, role: 'img', 'aria-label': title },
      ...axis.ticks.flatMap((v) => [
        svg('line', { class: 'grid', x1: 0, x2: '100%', y1: y(v), y2: y(v) }),
        svg('text', { class: 'axis', x: -6, y: y(v) + 4, 'text-anchor': 'end' }, `${v}%`)]),
      // The line is in its own box that stretches with the width; its stroke does not scale (see the styles).
      svg('svg', { viewBox: `0 0 100 ${H}`, preserveAspectRatio: 'none', width: '100%', height: H },
        svg('polyline', { class: 'score', points: points.map((p, i) => `${xAt(times[i]).toFixed(2)},${y(p.score).toFixed(1)}`).join(' ') })),
      ...changes.map((i) => svg('circle', { class: 'dot', 'data-point': fmtDate(points[i].date), cx: pct(xAt(times[i])), cy: y(points[i].score).toFixed(1), r: 3.5 },
        svg('title', {}, `${fmtDate(points[i].date)}: ${fmtPct(points[i].score)}`))),
      ...labelled.map((i) => svg('text', { class: 'val', x: pct(xAt(times[i])), y: (y(points[i].score) - 8).toFixed(1), 'text-anchor': 'middle' }, fmtPct(points[i].score))),
      ...dates.map((t, i) => svg('text', { class: i === 0 || i === dates.length - 1 ? 'date' : 'date mid', x: pct(t.x), y: H - 6,
        'text-anchor': dates.length === 1 ? (end > first ? 'start' : 'middle') : i === 0 ? 'start' : i === dates.length - 1 ? 'end' : 'middle' }, t.label)))),
    note);
  // The width of the card changes with the window: look again at every size.
  const box = el.querySelector('.md-line');
  if (box && typeof ResizeObserver !== 'undefined') new ResizeObserver(() => hideCollidingLabels(box)).observe(box);
  return el;
}

export function bandPill(score: number | null): HTMLElement {
  const b = bandOf(score);
  return b ? h('span', { class: `md-pill ${b}`, 'data-band': b }, bandLabel(b)) : h('span', { class: 'md-pill none' }, 'No data');
}

export function legend(): HTMLElement {
  return h('div', { class: 'md-legend' }, ...BANDS.map((b) =>
    h('span', {}, h('i', { class: b.band as Band }), `${b.label} (${b.range})`)));
}

/**
 * Adoption of mutation testing: how many of the active components (a pull request in the last 30 days) use it, overall and per
 * Sonar Portfolio. `partial` marks numbers that change while the page is still loading.
 */
export function adoptionCard(a: Adoption, partial = false): HTMLElement {
  const pct = a.pct;
  const left = h('div', { class: 'md-adopt-main' },
    h('div', { class: 'md-adopt-big' }, pct === null ? '-' : `${Math.round(pct)}%`),
    h('div', { class: 'md-adopt-cap' }, `${a.adopted} of ${a.active} active components use mutation testing`),
    h('div', { class: 'md-track md-adopt-track' }, h('span', { class: 'md-fill', style: `width:${pct ?? 0}%` })),
    h('div', { class: 'md-adopt-sub' }, `${a.active - a.adopted} active ${a.active - a.adopted === 1 ? 'component has' : 'components have'} not adopted yet`));
  const right = h('div', { class: 'md-hbars', 'data-adoption': 'portfolios' },
    ...a.byPortfolio.map((r) => h('div', { class: 'md-hbar md-adopt-row', 'data-portfolio-adoption': r.portfolio ?? '' },
      h('span', { class: 'n' }, r.portfolio ?? 'No portfolio'),
      h('span', { class: 'md-track' }, h('span', { class: `md-fill${r.pct !== null && r.pct < 50 ? ' needs' : ''}`, style: `width:${r.pct ?? 0}%` })),
      h('span', { class: 'p' }, `${r.adopted} of ${r.active}`, h('span', { class: 'md-muted' }, ` ${r.pct === null ? '' : `(${Math.round(r.pct)}%)`}`)))));
  return h('section', { class: 'md-card md-adopt', 'data-card': 'adoption' },
    h('h2', {}, 'Adoption of mutation testing (last 30 days)', partial ? h('span', { class: 'md-partial' }, 'partial - still loading') : null),
    h('div', { class: 'md-adopt-grid' }, left,
      h('div', {}, h('div', { class: 'md-adopt-title' }, 'Active components using mutation, by Sonar Portfolio'), right)),
    h('p', { class: 'md-note2' }, 'Active = a pull request analyzed in the last 30 days. Portfolios come from Sonar (not from mutation testing). A component in several portfolios counts in each; "No portfolio" = in none.'));
}
