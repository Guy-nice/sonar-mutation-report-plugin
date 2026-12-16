import { COLUMNS, sumMeasures, type Sums } from './columns';
import type { FileRow, PortfolioRef, PrResult, ProjectGate, ProjectResult, ScorePoint } from './types';

export const WINDOW_DAYS = 30;
export const OPEN_WINDOW_DAYS = 7;
const DAY_MS = 86_400_000;

export function ageDays(iso: string, now: Date): number {
  return (now.getTime() - new Date(iso).getTime()) / DAY_MS;
}

/** Negative ages (clock skew) count as inside the window. Unparseable dates are outside it. */
export function inWindow(r: PrResult, now: Date): boolean {
  const age = ageDays(r.pr.analysisDate, now);
  return Number.isNaN(age) ? false : age <= WINDOW_DAYS;
}

/** Sonar does not reliably expose open vs merged: open means analyzed recently. */
export function isOpen(r: PrResult, now: Date): boolean {
  const age = ageDays(r.pr.analysisDate, now);
  return !Number.isNaN(age) && age <= OPEN_WINDOW_DAYS;
}

export function isFailing(r: PrResult): boolean {
  return r.hasData && r.score !== null && r.score < r.threshold;
}

export function isPassing(r: PrResult): boolean {
  return r.hasData && r.score !== null && r.score >= r.threshold;
}

/** True when the list endpoint 404s: the server has no pull request analysis (needs Developer Edition or higher). */
export function isNoPrAnalysis(error: string | null): boolean {
  return error !== null && /HTTP 404 \/api\/project_pull_requests\/list/.test(error);
}

export function mean(values: number[]): number | null {
  return values.length === 0 ? null : values.reduce((a, v) => a + v, 0) / values.length;
}

/** A scored PR that also carries the score of its first run, so the effect of the agent can be shown. */
export function hasBefore(r: PrResult): boolean {
  return r.hasData && r.score !== null && r.scoreBefore !== null;
}

/** One decimal, half up: the rounding Sonar applies to the score it shows (JS toFixed and Python round differ on ties). */
export function round1(n: number): number {
  return Math.round(n * 10 + 1e-9) / 10;
}

/**
 * New-code score after minus before, in points, from the one-decimal values the page shows, so a PR the agent did
 * not improve reads +0.0 and never +0.1 (a tie such as 56.25 is 56.3 in Sonar's score and was 56.2 in the report).
 * Null when either is unknown.
 */
export function change(r: PrResult): number | null {
  return hasBefore(r) ? round1(round1(r.score as number) - round1(r.scoreBefore as number)) : null;
}

/**
 * Indexes of the analyses of a branch where its score changed, from the one-decimal values the page shows.
 * The first analysis is always one of them.
 */
export function scoreChanges(points: ScorePoint[]): number[] {
  return points.map((_, i) => i).filter((i) => i === 0 || round1(points[i].score) !== round1(points[i - 1].score));
}

/**
 * Which of the labelled analyses keep their label so that no two labels print on top of each other: a label is dropped
 * when its x is less than `minGap` from the one kept before it. The last one always keeps its label (it is the score
 * now): an earlier label that is too close to it is dropped instead. `xs` holds the x of every analysis.
 */
export function spreadLabels(xs: number[], labelled: number[], minGap: number): number[] {
  if (labelled.length === 0) return [];
  const kept: number[] = [];
  for (const i of labelled) if (kept.length === 0 || xs[i] - xs[kept[kept.length - 1]] >= minGap) kept.push(i);
  const last = labelled[labelled.length - 1];
  if (kept[kept.length - 1] !== last) {
    while (kept.length > 0 && xs[last] - xs[kept[kept.length - 1]] < minGap) kept.pop();
    kept.push(last);
  }
  return kept;
}

/** Smallest span of the score axis of a line, in points: with less, a change of one point would fill the chart. */
export const MIN_AXIS_SPAN = 20;

/**
 * The score axis of a line: `min` and `max` on multiples of 10 around the scores, at least MIN_AXIS_SPAN points
 * apart and inside 0 to 100, and the `ticks` to label. The axis does not start at 0, so the labels carry the scale.
 */
export function scoreAxis(points: ScorePoint[]): { min: number; max: number; ticks: number[] } {
  const scores = points.map((p) => Math.max(0, Math.min(100, p.score)));
  let min = scores.length === 0 ? 0 : Math.floor(Math.min(...scores) / 10) * 10;
  let max = scores.length === 0 ? 100 : Math.ceil(Math.max(...scores) / 10) * 10;
  while (max - min < MIN_AXIS_SPAN) {
    if (max < 100) max += 10;
    if (max - min < MIN_AXIS_SPAN && min > 0) min -= 10;
  }
  // A line for each 10 points on a short axis; on a long one the two ends and the middle.
  const step = max - min <= 40 ? 10 : (max - min) / 2;
  const ticks: number[] = [];
  for (let v = min; v <= max; v += step) ticks.push(v);
  return { min, max, ticks };
}

/** Most date labels under a line. */
export const MAX_DATE_TICKS = 5;

/**
 * Times for the date labels of a line: the first time, the last time and evenly spaced times between them.
 * One time when the analyses do not span any time.
 */
export function timeTicks(first: number, last: number, count = MAX_DATE_TICKS): number[] {
  if (!(last > first) || count < 2) return [first];
  return Array.from({ length: count }, (_, i) => first + ((last - first) * i) / (count - 1));
}

export function wasPassing(r: PrResult): boolean {
  return hasBefore(r) && (r.scoreBefore as number) >= r.threshold;
}

export interface ProjectSummary {
  key: string;
  name: string;
  error: string | null;
  /** PRs analyzed in the window. */
  total: number;
  /** PRs in the window with mutation data. */
  withData: number;
  /** The most recent PR with mutation data: the component row shows its numbers. */
  scanned: PrResult | null;
  before: number | null;
  after: number | null;
  change: number | null;
  /** ISO date of the last scan. */
  scanDate: string | null;
  durationSec: number | null;
  /** The project's Sonar quality gate. Null: unknown. */
  gate: ProjectGate | null;
  /** Main-branch measures of the whole project. Null: unknown. */
  main: Record<string, number> | null;
}

export function summarizeProject(res: ProjectResult, now: Date): ProjectSummary {
  const prs = res.prs.filter((r) => inWindow(r, now));
  const withData = prs.filter((r) => r.hasData);
  const scanned = [...withData].sort((a, b) => b.pr.analysisDate.localeCompare(a.pr.analysisDate))[0] ?? null;
  return {
    key: res.project.key,
    name: res.project.name,
    error: res.error,
    total: prs.length,
    withData: withData.length,
    scanned,
    before: scanned?.scoreBefore ?? null,
    after: scanned?.score ?? null,
    change: scanned ? change(scanned) : null,
    scanDate: scanned?.pr.analysisDate ?? null,
    durationSec: scanned?.durationSec ?? null,
    gate: res.gate ?? null,
    main: res.main ?? null,
  };
}

/** Where a project stands against its real Sonar quality gate, for the mutation conditions only. */
export type GateStatus = 'unknown' | 'not-gated' | 'pass' | 'fail' | 'no-data';

/**
 * The gate's mutation conditions against one pull request. Sonar evaluates only the new-code condition
 * (`new_mutation_score`) on a pull request. The overall condition (`mutation_score`) applies to a main-branch analysis, so it
 * never counts here (verified on sonartest: a PR with mutation_score 75 under "mutation_score < 80" still passes).
 * A condition with no measure is not evaluated, as in Sonar.
 */
export function prGateStatus(g: ProjectGate | null, r: PrResult | null): GateStatus {
  if (!g) return 'unknown';
  if (!g.newCode && !g.overall) return 'not-gated';
  if (!g.newCode || !r || r.score === null) return 'no-data';
  return r.score >= g.newCode.min ? 'pass' : 'fail';
}

/** The gate against the project's last pull request with mutation data. */
export function gateStatus(s: ProjectSummary): GateStatus {
  return prGateStatus(s.gate, s.scanned);
}

/** "New code at least 80%, Changed files at least 70%", or null when the gate has no mutation condition. */
export function gateScoreText(g: ProjectGate | null): string | null {
  if (!g) return null;
  const parts = [g.newCode ? `New code \u2265 ${g.newCode.min}%` : null, g.overall ? `Main \u2265 ${g.overall.min}%` : null].filter((x) => x !== null);
  return parts.length ? parts.join(', ') : null;
}

export interface OverallValues {
  /** Sonar's coverage of all the code (lines and branch conditions), from the sums of the rows. */
  coverage: number | null;
  /** Mutation score of the main branch: killed / total over the files the runs changed (not the whole repository). */
  score: number | null;
  /** Share of the code that mutation testing looked at. */
  reach: number | null;
}

/** Whole-project values from the main-branch measures of some projects: ratios of sums, so a big project weighs more. */
export function overallOf(mains: Array<Record<string, number> | null>): OverallValues {
  const sums: Sums = sumMeasures(mains.filter((m): m is Record<string, number> => m !== null));
  const value = (id: string) => (COLUMNS.find((c) => c.id === id) as (typeof COLUMNS)[number]).value(sums, 'overall');
  return { coverage: value('coverage'), score: value('score'), reach: value('reach') };
}

export interface OverviewSummary {
  projectsWithData: number;
  projectsTotal: number;
}

export function summarizeOverview(results: ProjectResult[], now: Date): OverviewSummary {
  const ok = results.filter((r) => !r.error);
  return {
    projectsWithData: ok.filter((r) => r.prs.some((p) => inWindow(p, now) && p.hasData)).length,
    projectsTotal: results.length,
  };
}

export type SortKey = 'name' | 'before' | 'after' | 'change' | 'coverage' | 'overall' | 'scan' | 'time';
export type SortDir = 'asc' | 'desc';

function sortValue(s: ProjectSummary, key: SortKey): number | string | null {
  switch (key) {
    case 'name': return s.name.toLowerCase();
    case 'before': return s.before;
    case 'after': return s.after;
    case 'change': return s.change;
    case 'coverage': return overallOf([s.main]).coverage;
    case 'overall': return overallOf([s.main]).score;
    case 'scan': return s.scanDate;
    case 'time': return s.durationSec;
  }
}

/** Projects without mutation data (or errored) always sort last, whatever the direction. Ties by name. */
export function sortProjects(list: ProjectSummary[], key: SortKey, dir: SortDir): ProjectSummary[] {
  const sign = dir === 'asc' ? 1 : -1;
  return [...list].sort((a, b) => {
    const aEmpty = a.withData === 0 || a.error !== null;
    const bEmpty = b.withData === 0 || b.error !== null;
    if (key !== 'name' && aEmpty !== bEmpty) return aEmpty ? 1 : -1;
    const av = sortValue(a, key);
    const bv = sortValue(b, key);
    if (av !== bv && av !== null && bv !== null) return (av < bv ? -1 : 1) * sign;
    if (av !== bv && (av === null || bv === null)) return av === null ? 1 : -1;
    return a.name.localeCompare(b.name);
  });
}

export function sortFilesWeakestFirst(files: FileRow[]): FileRow[] {
  return [...files].sort((a, b) => {
    if (a.score === b.score) return a.path.localeCompare(b.path);
    if (a.score === null) return 1;
    if (b.score === null) return -1;
    return a.score - b.score;
  });
}

export type Band = 'excellent' | 'good' | 'fair' | 'needs';

export const BANDS: Array<{ band: Band; label: string; range: string; min: number }> = [
  { band: 'excellent', label: 'Excellent', range: '90%+', min: 90 },
  { band: 'good', label: 'Good', range: '85–89%', min: 85 },
  { band: 'fair', label: 'Fair', range: '75–84%', min: 75 },
  { band: 'needs', label: 'Needs Work', range: '<75%', min: -Infinity },
];

/** Presentation band of a mutation score. This is not the quality gate: the gate is the per-project threshold. */
export function bandOf(score: number | null | undefined): Band | null {
  if (score === null || score === undefined || Number.isNaN(score)) return null;
  return (BANDS.find((b) => score >= b.min) as (typeof BANDS)[number]).band;
}

export function bandLabel(band: Band): string {
  return (BANDS.find((b) => b.band === band) as (typeof BANDS)[number]).label;
}

export interface Distribution {
  killed: number;
  survived: number;
  noCoverage: number;
  /** timeout + memory error + unknown: neither killed nor alive in the bar. */
  other: number;
  /** survived + no coverage. */
  alive: number;
  /** Share of killed among killed + alive, in percent. Null when both are zero. */
  killedPct: number | null;
}

export function distribution(prs: PrResult[]): Distribution {
  let killed = 0;
  let survived = 0;
  let noCoverage = 0;
  let other = 0;
  for (const r of prs) {
    if (!r.hasData) continue;
    const m = r.measures;
    killed += m.new_mutation_killed ?? 0;
    survived += m.new_mutation_survived ?? 0;
    noCoverage += m.new_mutation_no_coverage ?? 0;
    other += (m.new_mutation_timed_out ?? 0) + (m.new_mutation_memory_error ?? 0) + (m.new_mutation_unknown ?? 0);
  }
  const alive = survived + noCoverage;
  return { killed, survived, noCoverage, other, alive, killedPct: killed + alive > 0 ? (killed / (killed + alive)) * 100 : null };
}

/** Date (YYYY-MM-DD) of the most recent analysis, or null when there is none. */
export function lastUpdated(prs: PrResult[]): string | null {
  const times = prs.map((r) => new Date(r.pr.analysisDate).getTime()).filter((t) => !Number.isNaN(t));
  return times.length ? new Date(Math.max(...times)).toISOString().slice(0, 10) : null;
}

/** A component is live when it has at least one PR with mutation data inside the window (summaries are already windowed). */
export function isLive(s: ProjectSummary): boolean {
  return s.error === null && s.withData > 0;
}

export interface PortfolioGroup {
  /** Sonar Portfolio name. Null = components that are in no portfolio. */
  portfolio: string | null;
  rows: ProjectSummary[];
}

/** Portfolios A-Z, "no portfolio" last. A component in several portfolios is listed under each. Row order is the input order. */
export function groupByPortfolio(list: ProjectSummary[], portfolios: PortfolioRef[]): PortfolioGroup[] {
  const of = new Map<string, string[]>();
  for (const p of portfolios) for (const k of p.projectKeys) of.set(k, [...(of.get(k) ?? []), p.name]);
  const map = new Map<string | null, ProjectSummary[]>();
  for (const s of list) for (const name of of.get(s.key) ?? [null]) map.set(name, [...(map.get(name) ?? []), s]);
  return [...map.entries()]
    .map(([portfolio, rows]) => ({ portfolio, rows }))
    .sort((a, b) => (a.portfolio === null ? 1 : b.portfolio === null ? -1 : a.portfolio.localeCompare(b.portfolio)));
}

export interface Adoption {
  /** Components with at least one pull request analyzed in the window: the 100%. */
  active: number;
  /** Active components with mutation data on at least one of those pull requests. */
  adopted: number;
  /** adopted / active in percent. Null when nothing is active. */
  pct: number | null;
  /** Per Sonar Portfolio (A-Z, "no portfolio" last). A component in several portfolios counts in each. */
  byPortfolio: Array<{ portfolio: string | null; active: number; adopted: number; pct: number | null }>;
}

/** Share of active components that use mutation. Components with an error are not counted: their state is unknown. */
export function adoption(list: ProjectSummary[], portfolios: PortfolioRef[]): Adoption {
  const active = list.filter((s) => s.error === null && s.total > 0);
  const adopted = active.filter(isLive).length;
  return {
    active: active.length,
    adopted,
    pct: active.length === 0 ? null : (adopted / active.length) * 100,
    byPortfolio: groupByPortfolio(active, portfolios).map((g) => {
      const n = g.rows.filter(isLive).length;
      return { portfolio: g.portfolio, active: g.rows.length, adopted: n, pct: g.rows.length === 0 ? null : (n / g.rows.length) * 100 };
    }),
  };
}
