import { fmtDate, fmtDuration, fmtPct, projectPageUrl } from '../format';
import { dormantProjects, forgetDormant, knownAdopters, rememberAdopter, rememberDormant } from '../store';
import {
  adoption, distribution, gateStatus, groupByPortfolio, hasBefore, inWindow, isLive, isNoPrAnalysis, mean, overallOf, sortProjects, summarizeOverview, summarizeProject,
  type PortfolioGroup, type ProjectSummary, type SortDir, type SortKey,
} from '../model';
import { injectStyles } from '../styles';
import type { DataSource, PortfolioRef, ProjectRef, ProjectResult } from '../types';
import { clear, h, type Child } from './dom';
import {
  DISTRIBUTION_TITLE, adoptionCard, bandPill, card, changeCell, distributionCard, gateResultCell, gateScoreCell, gatedCell, legend, pageHeader, pairedBarChart, summaryTiles,
} from './widgets';

const TITLE = 'Mutation overview';
/** The portfolio filter value for components without a portfolio. */
const NO_PORTFOLIO = '\u0000none';
/** Longest wait between repaints while projects stream in. */
const PAINT_MS = 250;

/**
 * `num` columns are right-aligned. The gate columns and Status have no sort key: they are derived from the scores.
 * Before, After and Change are the last pull request (new code). Coverage and the mutation score of the main branch
 * are the whole project ("overall").
 */
const COLUMNS: Array<{ key: SortKey | null; label: string; num?: boolean }> = [
  { key: 'name', label: 'Component' },
  { key: 'before', label: 'Before', num: true },
  { key: 'after', label: 'After', num: true },
  { key: 'change', label: 'Change (pts)', num: true },
  { key: null, label: 'Gated' },
  { key: null, label: 'Gate score' },
  { key: null, label: 'Gate result' },
  { key: null, label: 'Status' },
  { key: 'coverage', label: 'Coverage (all code)', num: true },
  { key: 'overall', label: 'Mutation score (main)', num: true },
  { key: 'scan', label: 'Last scan' },
  { key: 'time', label: 'Time taken', num: true },
];

export function renderOverview(root: HTMLElement, data: DataSource, now: () => Date = () => new Date()): { reload(): Promise<void>; dispose(): void } {
  injectStyles();
  const results = new Map<string, ProjectResult>();
  let projects: ProjectRef[] = [];
  let loading = true;
  let portfolioDefs: PortfolioRef[] = [];
  /** When the last load finished: shown on the ready mark. */
  let readyAt: Date | null = null;
  /** Components not checked this time: no pull request in the window when last checked, less than a day ago. */
  let skipped = 0;
  /** Weakest components first: that is where a manager looks. */
  let sortKey: SortKey = 'after';
  let sortDir: SortDir = 'asc';
  /** Group headers the user collapsed. */
  const collapsed = new Set<string>();
  let portfolio = '';
  /** Bumped by every load and by dispose: results of an older load are dropped. */
  let loadId = 0;
  let paintTimer: ReturnType<typeof setTimeout> | null = null;

  const body = h('div', { class: 'md' });
  root.replaceChildren(body);

  function row(s: ProjectSummary): HTMLElement {
    const tr = h('tr', { 'data-project': s.key });
    tr.append(h('td', {}, h('a', { href: projectPageUrl(s.key) }, h('b', {}, s.name))));
    if (s.error) {
      tr.append(
        h('td', { 'data-col': 'error', colspan: COLUMNS.length - 1 }, h('span', { class: 'md-muted' }, `unavailable (${s.error}) `),
          h('button', { class: 'md-link', 'data-action': 'retry', onclick: () => retry(s.key) }, 'retry')),
      );
      return tr;
    }
    tr.append(
      h('td', { 'data-col': 'before', class: 'num' }, fmtPct(s.before)),
      h('td', { 'data-col': 'after', class: 'num' }, fmtPct(s.after)),
      h('td', { 'data-col': 'change', class: 'num' }, changeCell(s.change)),
      h('td', { 'data-col': 'gated' }, gatedCell(s)),
      h('td', { 'data-col': 'gate-score' }, gateScoreCell(s)),
      h('td', { 'data-col': 'gate-result' }, gateResultCell(gateStatus(s))),
      h('td', { 'data-col': 'status' }, bandPill(s.after)),
      ...overallCells(overallOf([s.main])),
      h('td', { 'data-col': 'scan' }, s.scanDate ? fmtDate(s.scanDate) : h('span', { class: 'md-muted' }, s.total === 0 ? 'no PRs in the last 30 days' : 'never scanned')),
      h('td', { 'data-col': 'time', class: 'num' }, fmtDuration(s.durationSec)),
    );
    return tr;
  }

  /** Mean of the components that report both scores, so the row compares like with like. */
  /** Coverage of all the code, and the mutation score of the main branch with its reach in the tooltip. */
  function overallCells(o: ReturnType<typeof overallOf>): HTMLElement[] {
    return [
      h('td', { 'data-col': 'coverage', class: 'num' }, fmtPct(o.coverage)),
      h('td', { 'data-col': 'overall', class: 'num', ...(o.score !== null && o.reach !== null ? { title: `Mutation reach ${fmtPct(o.reach)} of the code` } : {}) },
        fmtPct(o.score)),
    ];
  }

  /** A portfolio or total row. Scores are means of the components; coverage and the main-branch score are ratios of sums. */
  function summaryRow(label: Child, rows: ProjectSummary[], cls: string, attrs: Record<string, string> = {}, onclick?: () => void): HTMLElement | null {
    const both = rows.filter((s) => s.scanned && hasBefore(s.scanned));
    const times = rows.filter((s) => s.durationSec !== null).map((s) => s.durationSec as number);
    const scans = rows.map((s) => s.scanDate).filter((d): d is string => d !== null).sort();
    const known = rows.filter((s) => s.gate !== null);
    const gated = known.filter((s) => gateStatus(s) !== 'not-gated').length;
    const status = rows.map(gateStatus);
    const pass = status.filter((x) => x === 'pass').length;
    const fail = status.filter((x) => x === 'fail').length;
    // Older agents report no first score: show what exists (the after score) and leave the rest empty.
    const afters = rows.map((s) => s.after).filter((v): v is number => v !== null);
    const before = both.length ? mean(both.map((s) => s.before as number)) : null;
    const after = both.length ? mean(both.map((s) => s.after as number)) : mean(afters);
    const tr = h('tr', { class: cls, ...attrs, ...(onclick ? { onclick } : {}) }, h('td', {}, label));
    tr.append(
      h('td', { class: 'num' }, fmtPct(before)), h('td', { class: 'num' }, fmtPct(after)),
      h('td', { class: 'num' }, changeCell(before !== null && after !== null ? after - before : null)),
      h('td', {}, known.length ? `${gated} of ${known.length} gated` : '-'),
      h('td', {}, '-'),
      h('td', {}, gated ? `${pass} pass, ${fail} fail` : '-'),
      h('td', {}, bandPill(after)),
      ...overallCells(overallOf(rows.map((s) => s.main))),
      h('td', {}, scans.length ? fmtDate(scans[scans.length - 1]) : '-'),
      h('td', { class: 'num' }, times.length ? fmtDuration(times.reduce((a, v) => a + v, 0)) : '-'));
    return tr;
  }

  function groupRows(g: PortfolioGroup): HTMLElement[] {
    const id = g.portfolio ?? NO_PORTFOLIO;
    const open = !collapsed.has(id);
    const label = h('span', {}, h('span', { class: 'md-caret' }, open ? '▾' : '▸'), ' ', h('b', {}, g.portfolio ?? 'No portfolio'),
      h('span', { class: 'md-muted' }, `  ${g.rows.length} ${g.rows.length === 1 ? 'component' : 'components'}`));
    const head = summaryRow(label, g.rows, 'md-group', { 'data-portfolio': id }, () => { if (open) collapsed.add(id); else collapsed.delete(id); paint(); }) as HTMLElement;
    return [head, ...(open ? g.rows.map(row) : [])];
  }

  /** While projects stream in, repaint at most every PAINT_MS: one repaint per project is quadratic on a big server. */
  function schedulePaint(): void {
    if (paintTimer !== null) return;
    paintTimer = setTimeout(() => { paintTimer = null; paint(); }, PAINT_MS);
  }

  /** Tells the user whether the numbers below are final: progress while loading, a ready mark with the time when done. */
  function statusBar(): HTMLElement {
    if (loading) {
      const known = projects.length > 0;
      const pct = known ? Math.round((results.size / projects.length) * 100) : 0;
      return h('div', { class: 'md-status loading', 'data-status': 'loading', role: 'status' },
        h('span', { class: 'md-spin', 'aria-hidden': 'true' }),
        h('div', { class: 'md-status-main' },
          h('b', {}, known ? `Loading data: ${results.size} of ${projects.length} components (${pct}%)` : 'Loading components and portfolios...'),
          h('span', { class: 'md-muted' }, ' The numbers below are partial and change until loading is done.'),
          h('div', { class: 'md-track md-status-track' }, h('span', { class: 'md-fill', style: `width:${pct}%` }))));
    }
    return h('div', { class: 'md-status ready', 'data-status': 'ready', role: 'status' },
      h('span', { class: 'md-tickmark', 'aria-hidden': 'true' }, '✓'),
      h('div', { class: 'md-status-main' },
        h('b', {}, 'Data ready'),
        h('span', { class: 'md-muted' }, ` ${projects.length - skipped} components checked${readyAt ? ` at ${readyAt.toTimeString().slice(0, 5)}` : ''}${skipped > 0 ? `, ${skipped} skipped (no pull request in 30 days when last checked; Refresh checks all)` : ''}. `),
        h('button', { class: 'md-link', 'data-action': 'refresh-status', onclick: () => void reload() }, 'Refresh')));
  }

  function paint(): void {
    if (paintTimer !== null) { clearTimeout(paintTimer); paintTimer = null; }
    const list = [...results.values()];
    if (!loading && list.length > 0 && list.every((r) => isNoPrAnalysis(r.error))) {
      clear(body);
      body.append(h('h1', {}, TITLE),
        h('p', { class: 'md-note' }, 'This Sonar server has no pull request analysis (Developer Edition or higher is needed), so there is nothing to show.'));
      return;
    }
    const o = summarizeOverview(list, now());
    const windowPrs = list.filter((r) => !r.error).flatMap((r) => r.prs.filter((p) => inWindow(p, now())));
    const all = list.map((r) => summarizeProject(r, now()));
    const liveGroups = groupByPortfolio(all.filter(isLive), portfolioDefs);
    const portfolios = liveGroups.map((g) => g.portfolio).filter((p): p is string => p !== null);
    const hasNoPortfolio = liveGroups.some((g) => g.portfolio === null);
    let summaries = all;
    // Only live components: a PR with mutation data in the window. The rest is counted, not listed.
    const dormant = all.filter((s) => !isLive(s) && s.error === null).length;
    summaries = summaries.filter((s) => isLive(s) || s.error !== null);
    if (portfolio) summaries = summaries.filter((s) => groupByPortfolio([s], portfolioDefs).some((g) => (portfolio === NO_PORTFOLIO ? g.portfolio === null : g.portfolio === portfolio)));
    summaries = sortProjects(summaries, sortKey, sortDir);

    const pairs = groupByPortfolio(all.filter(isLive), portfolioDefs)
      .map((g) => ({ name: g.portfolio ?? 'No portfolio', rows: g.rows.filter((s) => s.scanned && hasBefore(s.scanned)) }))
      .filter((g) => g.rows.length > 0)
      .map((g) => ({
        key: g.name, label: `${g.name} (${g.rows.length})`,
        before: mean(g.rows.map((s) => s.before as number)), after: mean(g.rows.map((s) => s.after as number)) as number,
        tick: g.rows[0].scanned?.threshold ?? 80,
      }))
      .sort((a, b) => b.after - a.after || a.label.localeCompare(b.label));

    const head = h('tr', {}, ...COLUMNS.map((c) => {
      const num = c.num ? 'num ' : '';
      if (c.key === null) return h('th', { class: num.trim() }, c.label);
      const key = c.key;
      return h('th', { class: `sortable ${num}${sortKey === key ? sortDir : ''}`, 'data-sort': key, onclick: () => {
        if (sortKey === key) sortDir = sortDir === 'desc' ? 'asc' : 'desc';
        else { sortKey = key; sortDir = key === 'name' ? 'asc' : 'desc'; }
        paint();
      } }, c.label);
    }));

    const live = summaries.filter((s) => !s.error);
    const groups = groupByPortfolio(live, portfolioDefs);
    const failed = summaries.filter((s) => s.error);
    const totals = summaryRow('All live components', live, 'md-sum', { 'data-row': 'total' });
    clear(body);
    body.append(
      ...pageHeader(TITLE, windowPrs, `${o.projectsWithData} live ${o.projectsWithData === 1 ? 'component' : 'components'} in ${liveGroups.length} ${liveGroups.length === 1 ? 'portfolio' : 'portfolios'}`),
      statusBar(),
      adoptionCard(adoption(all, portfolioDefs), loading),
      summaryTiles(windowPrs, now()),
      h('div', { class: 'md-cards' },
        card('Before → After Agent, by Portfolio', 'scores', pairedBarChart(pairs, loading ? 'Loading...' : 'No portfolio has a score yet.')),
        distributionCard(DISTRIBUTION_TITLE, distribution(windowPrs))),
      card('Component changes, by portfolio', 'details',
        h('div', { class: 'md-filters' },
          h('span', {}, `Live components only: a pull request with mutation data in the last 30 days${dormant > 0 ? ` (${dormant} without a recent mutation run hidden)` : ''}`),
          portfolios.length === 0 ? null : h('label', {}, 'Portfolio ',
            h('select', { 'data-filter': 'portfolio', onchange: (e: Event) => { portfolio = (e.target as HTMLSelectElement).value; paint(); } },
              h('option', { value: '', ...(portfolio === '' ? { selected: 'selected' } : {}) }, 'All'),
              ...portfolios.map((p) => h('option', { value: p, ...(portfolio === p ? { selected: 'selected' } : {}) }, p)),
              hasNoPortfolio ? h('option', { value: NO_PORTFOLIO, ...(portfolio === NO_PORTFOLIO ? { selected: 'selected' } : {}) }, 'No portfolio') : null)),
          h('button', { class: 'md-link', 'data-action': 'refresh', onclick: () => void reload() }, 'Refresh')),
        projects.length === 0 && !loading
          ? h('p', { class: 'md-muted' }, 'No components found.')
          : summaries.length === 0 && !loading
            ? h('p', { class: 'md-muted' }, 'No live components: no pull request with mutation data in the last 30 days.')
            : h('div', { class: 'md-scroll' }, h('table', { class: 'md-table md-wide' }, h('thead', {}, head), h('tbody', {}, ...groups.flatMap(groupRows), ...failed.map(row), totals))),
        legend(),
        h('p', { class: 'md-note2' }, 'Only live components are listed (a pull request with mutation data in the last 30 days), grouped by Sonar Portfolio (a component in several portfolios is listed under each). Click a portfolio to collapse it. Each component row is its most recent pull request with mutation data; a portfolio row averages its components. Before = new-code score of its first run; After = score after the agent wrote tests. Gated = the component\'s Sonar quality gate has a mutation condition. Gate score = the lowest score the gate accepts (Main = a condition on the main branch, which Sonar does not check on a pull request). Gate result = the last pull request against those scores. Status is the band of the After score. Coverage (all code) is Sonar\'s coverage of the main branch. Mutation score (main) is the main-branch score over the files that mutation runs changed, not the whole repository (the tooltip shows the mutation reach). Time taken = the whole agent run. Portfolio and total rows average the scores of their components; coverage and the main-branch score are ratios of sums.')),
    );
  }

  async function retry(key: string): Promise<void> {
    const p = projects.find((x) => x.key === key);
    if (!p) return;
    const id = loadId;
    const res = await data.loadProject(p);
    if (id !== loadId) return;
    results.set(key, res);
    paint();
  }

  async function load(clearFirst: boolean): Promise<void> {
    const id = ++loadId;
    if (clearFirst) { data.clearCache(); forgetDormant(); }
    results.clear();
    skipped = 0;
    loading = true;
    readyAt = null;
    paint();
    try {
      const [list, defs] = await Promise.all([data.listProjects(), data.listPortfolios()]);
      if (id !== loadId) return;
      portfolioDefs = defs;
      // Projects that had mutation data last time load first, so the page fills in at once on a big server.
      const known = knownAdopters();
      projects = [...list].sort((a, b) => Number(known.has(b.key)) - Number(known.has(a.key)));
    } catch (e) {
      if (id !== loadId) return;
      loading = false;
      clear(body);
      body.append(h('h1', {}, TITLE), h('p', { class: 'md-fail' }, `Could not load components: ${e instanceof Error ? e.message : String(e)}`));
      return;
    }
    paint();
    const dormant = dormantProjects(now().getTime());
    const found: string[] = [];
    await Promise.all(projects.map(async (p) => {
      if (dormant.has(p.key)) {
        skipped++;
        results.set(p.key, { project: p, prs: [], error: null });
        return;
      }
      const res = await data.loadProject(p);
      if (id !== loadId) return;
      results.set(p.key, res);
      if (res.prs.some((r) => r.hasData)) rememberAdopter(p.key);
      if (res.error === null && !res.prs.some((r) => inWindow(r, now()))) found.push(p.key);
      schedulePaint();
    }));
    if (id !== loadId) return;
    rememberDormant(found, now().getTime());
    loading = false;
    readyAt = now();
    paint();
  }
  const reload = () => load(true);
  void load(false);

  return { reload, dispose: () => { loadId++; if (paintTimer !== null) { clearTimeout(paintTimer); paintTimer = null; } } };
}
