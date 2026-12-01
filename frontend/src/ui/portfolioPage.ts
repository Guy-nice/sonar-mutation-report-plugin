import { COLUMNS, MIN_REACH_PCT, allInputKeys, isSample, sumMeasures, type Column, type Scope, type Sums } from '../columns';
import { fmtDate, fmtInt, fmtPct, projectPageUrl, sonarBase } from '../format';
import { WINDOW_DAYS, adoption, isLive, summarizeProject, type ProjectSummary } from '../model';
import { injectStyles } from '../styles';
import type { DataSource, PortfolioRow } from '../types';
import { clear, h } from './dom';
import { adoptionCard, card, changeCell } from './widgets';

type View = Scope | 'prs';

interface Line {
  row: PortfolioRow | null; // null = the total row
  sums: Sums;
}

const fmt = (col: Column, v: number | null): string => (col.format === 'pct' ? fmtPct(v) : fmtInt(v));

/** The columns of the "Pull requests" view: what the latest pull request with mutation data says, per project. */
interface PrColumn {
  id: string;
  label: string;
  help: string;
  num: boolean;
  /** Value to sort by. Null sorts last. */
  sort: (s: ProjectSummary) => number | string | null;
}
const PR_COLUMNS: PrColumn[] = [
  { id: 'pr', label: 'Latest PR', help: 'The most recent pull request with mutation data', num: false, sort: (s) => (s.scanned ? Number(s.scanned.pr.key) : null) },
  { id: 'scan', label: 'Last scan', help: 'Date of that pull request analysis', num: false, sort: (s) => s.scanDate },
  { id: 'before', label: 'Before', help: 'New-code score of the first run, before the agent wrote tests', num: true, sort: (s) => s.before },
  { id: 'after', label: 'After', help: 'New-code score of that pull request', num: true, sort: (s) => s.after },
  { id: 'change', label: 'Change (pts)', help: 'After minus before', num: true, sort: (s) => s.change },
  { id: 'survived', label: 'Survived', help: 'Mutants a test ran but did not catch', num: true, sort: (s) => s.scanned?.measures.new_mutation_survived ?? null },
  { id: 'noCoverage', label: 'No coverage', help: 'Mutants no test reaches', num: true, sort: (s) => s.scanned?.measures.new_mutation_no_coverage ?? null },
  { id: 'prs', label: 'PRs with data', help: `Pull requests of the last ${WINDOW_DAYS} days with mutation data`, num: true, sort: (s) => s.withData },
];

/**
 * Breakdown of one Sonar Portfolio. Two kinds of data, kept apart because they come from different analyses:
 *  - Overall code / New code: Sonar's measures of each project's main branch (coverage, and mutation where a main-branch
 *    scan carried a report). The columns come from the registry in ../columns.ts.
 *  - Pull requests: the latest pull request with mutation data of each project in the last 30 days, and how many
 *    projects use mutation testing at all. Mutation results are mostly published on pull requests, so this is where they are.
 */
export async function renderPortfolioPage(root: HTMLElement, data: DataSource, portfolioKey: string, now: () => Date = () => new Date()): Promise<void> {
  injectStyles();
  const box = h('div', { class: 'md' });
  root.replaceChildren(box);
  box.append(h('h1', {}, 'Mutation breakdown'), h('p', { class: 'md-muted' }, 'Loading projects...'));

  let name = portfolioKey;
  let rows: PortfolioRow[];
  try {
    const b = await data.loadPortfolioBreakdown(portfolioKey, allInputKeys());
    name = b.name;
    rows = b.rows;
  } catch (e) {
    clear(box);
    box.append(h('h1', {}, 'Mutation breakdown'), h('p', { class: 'md-fail' }, `Could not load this portfolio: ${e instanceof Error ? e.message : String(e)}`));
    return;
  }

  let view: View = 'overall';
  let sortId = 'name';
  let dir: 1 | -1 = 1;
  const holder = h('div', {});
  const adoptionHolder = h('div', {});

  // Pull request data streams in project by project: it is one request or more per project, so it must not block the page.
  const summaries = new Map<string, ProjectSummary>();
  let prDone = 0;
  const loading = () => prDone < rows.length;

  const scopeOf = (): Scope => (view === 'new' ? 'new' : 'overall');
  const cellValue = (col: Column, l: Line): number | null => col.value(l.sums, scopeOf());
  const reachOf = (l: Line): number | null => COLUMNS.find((c) => c.id === 'reach')!.value(l.sums, scopeOf());

  function valueCell(col: Column, l: Line): HTMLElement {
    const value = cellValue(col, l);
    const reach = reachOf(l);
    const sample = isSample(col, reach);
    return h('td', {
      class: `num${sample ? ' md-dim' : ''}`, 'data-col': col.id,
      ...(sample ? { title: `Only ${fmtPct(reach)} of the code is mutation tested (below ${MIN_REACH_PCT}%). Read this as a sample, not as the score of the code.` } : {}),
    }, fmt(col, value));
  }

  const header = (id: string, label: string, help: string, num: boolean) =>
    h('th', { class: `sortable${num ? ' num' : ''}${sortId === id ? (dir === 1 ? ' asc' : ' desc') : ''}`, 'data-sort': id, title: help,
      onclick: () => { if (sortId === id) dir = dir === 1 ? -1 : 1; else { sortId = id; dir = 1; } paint(); } }, label);

  /** Ascending, a missing value last whatever the direction. */
  function compare<T>(a: T, b: T, get: (x: T) => number | string | null, nameOf: (x: T) => string): number {
    const x = get(a);
    const y = get(b);
    if (x === null && y === null) return nameOf(a).localeCompare(nameOf(b));
    if (x === null) return 1;
    if (y === null) return -1;
    return dir * (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y)));
  }

  function paintMain(): void {
    const total: Line = { row: null, sums: sumMeasures(rows.map((r) => r.measures)) };
    const list: Line[] = rows.map((r) => ({ row: r, sums: r.measures }));
    const sorted = [...list].sort((a, b) => {
      if (sortId === 'name') return dir * a.row!.name.localeCompare(b.row!.name);
      const col = COLUMNS.find((c) => c.id === sortId);
      return col ? compare(a, b, (l) => cellValue(col, l), (l) => l.row!.name) : 0;
    });
    holder.append(h('table', { class: 'md-table' },
      h('thead', {}, h('tr', {}, header('name', 'Project', 'Project name', false), ...COLUMNS.map((c) => header(c.id, c.label, c.help, true)))),
      h('tbody', {},
        h('tr', { class: 'md-sum', 'data-row': 'total' }, h('td', {}, `Portfolio total (${rows.length} projects)`), ...COLUMNS.map((c) => valueCell(c, total))),
        ...sorted.map((l) => h('tr', { 'data-project': l.row!.key },
          h('td', {}, h('a', { href: projectPageUrl(l.row!.key) }, l.row!.name)),
          ...COLUMNS.map((c) => valueCell(c, l)))))));
  }

  function paintPrs(): void {
    const all = rows.map((r) => summaries.get(r.key)).filter((s): s is ProjectSummary => s !== undefined);
    const live = all.filter(isLive);
    const hidden = rows.length - live.length;
    const sorted = [...live].sort((a, b) => {
      if (sortId === 'name') return dir * a.name.localeCompare(b.name);
      const col = PR_COLUMNS.find((c) => c.id === sortId);
      return col ? compare(a, b, col.sort, (s) => s.name) : 0;
    });
    // Weighted: the score of all the latest pull requests together (killed / total), not a mean of their scores.
    const m = sumMeasures(live.map((s) => s.scanned!.measures));
    const score = m.new_mutation_total ? (100 * (m.new_mutation_killed ?? 0)) / m.new_mutation_total : null;
    holder.append(h('table', { class: 'md-table' },
      h('thead', {}, h('tr', {}, header('name', 'Project', 'Project name', false), ...PR_COLUMNS.map((c) => header(c.id, c.label, c.help, c.num)))),
      h('tbody', {},
        h('tr', { class: 'md-sum', 'data-row': 'total' },
          h('td', {}, `Projects using mutation (${live.length})`), h('td', {}, ''), h('td', {}, ''),
          h('td', { class: 'num' }, '-'), h('td', { 'data-col': 'after', class: 'num' }, fmtPct(score)), h('td', { class: 'num' }, '-'),
          h('td', { 'data-col': 'survived', class: 'num' }, fmtInt(m.new_mutation_survived ?? null)),
          h('td', { 'data-col': 'noCoverage', class: 'num' }, fmtInt(m.new_mutation_no_coverage ?? null)), h('td', { class: 'num' }, '')),
        ...sorted.map((s) => h('tr', { 'data-project': s.key },
          h('td', {}, h('a', { href: projectPageUrl(s.key) }, s.name)),
          h('td', { 'data-col': 'pr' }, `#${s.scanned!.pr.key}`),
          h('td', { 'data-col': 'scan' }, fmtDate(s.scanDate)),
          h('td', { 'data-col': 'before', class: 'num' }, fmtPct(s.before)),
          h('td', { 'data-col': 'after', class: 'num' }, fmtPct(s.after)),
          h('td', { 'data-col': 'change', class: 'num' }, changeCell(s.change)),
          h('td', { 'data-col': 'survived', class: 'num' }, fmtInt(s.scanned!.measures.new_mutation_survived ?? null)),
          h('td', { 'data-col': 'noCoverage', class: 'num' }, fmtInt(s.scanned!.measures.new_mutation_no_coverage ?? null)),
          h('td', { 'data-col': 'prs', class: 'num' }, String(s.withData)))))));
    if (live.length === 0 && !loading()) holder.append(h('p', { class: 'md-muted', 'data-note': 'no-pr-data' }, `No project of this portfolio has a pull request with mutation data in the last ${WINDOW_DAYS} days.`));
    if (hidden > 0 && !loading()) holder.append(h('p', { class: 'md-note2', 'data-note': 'hidden' }, `${hidden} of ${rows.length} projects ${hidden === 1 ? 'has' : 'have'} no pull request with mutation data in the last ${WINDOW_DAYS} days and ${hidden === 1 ? 'is' : 'are'} not listed.`));
  }

  function paint(): void {
    clear(holder);
    if (view === 'prs') paintPrs(); else paintMain();
  }

  function paintAdoption(): void {
    clear(adoptionHolder);
    const list = rows.map((r) => summaries.get(r.key)).filter((s): s is ProjectSummary => s !== undefined);
    adoptionHolder.append(adoptionCard(adoption(list, [{ key: portfolioKey, name, projectKeys: rows.map((r) => r.key) }]), loading()));
  }

  const hasMainMutation = () => rows.some((r) => (r.measures.mutation_total ?? 0) > 0 || (r.measures.new_mutation_total ?? 0) > 0);

  const open = (id: View) => () => { view = id; sortId = 'name'; dir = 1; render(); };
  const tab = (id: View, label: string) => h('button', { class: `md-tab${view === id ? ' on' : ''}`, 'data-scope': id, onclick: open(id) }, label);

  function render(): void {
    clear(box);
    box.append(
      h('a', { class: 'md-back', href: `${sonarBase()}/extension/mutationreport/overview`, 'data-action': 'back' }, '← Mutation overview'),
      h('h1', {}, `Mutation breakdown - ${name}`));
    if (rows.length === 0) {
      box.append(h('p', { class: 'md-muted' }, 'This portfolio has no projects you may see.'));
      return;
    }
    paintAdoption();
    box.append(adoptionHolder,
      h('div', { class: 'md-tabs' }, tab('overall', 'Overall code'), tab('new', 'New code'), tab('prs', `Pull requests (${WINDOW_DAYS} days)`)));
    paint();
    const note = view === 'prs'
      ? `Mutation results are mostly published on pull requests, so this view reads them. Each project shows its latest pull request with mutation data in the last ${WINDOW_DAYS} days. The total score is killed / total over those pull requests, not an average. Coverage is on the other views.`
      : 'Totals are sums over the projects, not averages of percentages. Coverage is Sonar\'s own, for the main branch of each project. '
        + `Mutation columns show data published on the main branch. A mutation score under ${MIN_REACH_PCT}% reach is greyed out: it is a sample, not the score of the code. `
        + (view === 'new' ? 'Mutation measures of new code come from pull request analyses and are not published on the main branch, so they show "-" here. ' : '');
    box.append(card(view === 'prs' ? 'Pull requests' : 'Projects', 'breakdown',
      view !== 'prs' && !hasMainMutation()
        ? h('div', { class: 'md-note', 'data-note': 'no-main-mutation' }, 'No project here has mutation data on its main branch. Mutation results come from pull requests: ',
          h('button', { class: 'md-link', 'data-action': 'to-prs', onclick: open('prs') }, `see the Pull requests (${WINDOW_DAYS} days) view`), '.')
        : null,
      holder, h('p', { class: 'md-note2' }, note)));
  }
  render();

  // Load the pull requests of every project; the data source caps the parallel requests. Repaint in batches.
  let sinceRepaint = 0;
  await Promise.all(rows.map(async (r) => {
    try {
      summaries.set(r.key, summarizeProject(await data.loadProject({ key: r.key, name: r.name }), now()));
    } catch (e) {
      summaries.set(r.key, { key: r.key, name: r.name, error: e instanceof Error ? e.message : String(e), total: 0, withData: 0, scanned: null, before: null, after: null, change: null, scanDate: null, durationSec: null, gate: null, main: null });
    }
    prDone++;
    if (++sinceRepaint >= 8 || !loading()) {
      sinceRepaint = 0;
      paintAdoption();
      if (view === 'prs') paint();
    }
  }));
}
