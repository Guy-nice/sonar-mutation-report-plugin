import { COLUMNS } from './columns';
import { sonarBase } from './format';
import { WINDOW_DAYS } from './model';
import {
  DEFAULT_THRESHOLD, type DataSource, type PortfolioBreakdown, type PortfolioRef, type FileRow, type MetricInfo, type PrResult, type ProjectGate, type ProjectRef,
  type ProjectResult, type PullRequestRef, type ScorePoint, type SurvivorRow,
} from './types';

export const MAX_CONCURRENCY = 6;
export const CACHE_TTL_MS = 5 * 60_000;
export const PAGE_SIZE = 500;
/** Most pages one list read takes: 100 000 items at PAGE_SIZE. A server that never ends its list must not loop for ever. */
export const MAX_PAGES = 200;
export const MAX_METRIC_KEYS = 50;
export const SURVIVOR_RULES = 'external_mutation-report:survived,external_mutation-report:no-coverage';
export const PR_METRICS = [
  'new_mutation_score', 'mutation_threshold', 'new_mutation_total', 'new_mutation_killed', 'new_mutation_survived',
  'new_mutation_no_coverage', 'new_mutation_timed_out', 'new_mutation_memory_error', 'new_mutation_unknown',
  'new_mutation_test_strength', 'new_mutation_score_before', 'mutation_run_duration',
  // The pull request's score over the files it changed: the gate condition on `mutation_score` reads it.
  'mutation_score',
];
/** Main-branch measures of the whole project: coverage, and the inputs of mutation reach and score (all code scope). */
export const MAIN_METRICS = [...new Set(
  COLUMNS.filter((c) => ['coverage', 'reach', 'score'].includes(c.id)).flatMap((c) => c.inputs('overall')),
)];
const FILE_METRICS = ['new_mutation_score', 'new_mutation_alive', 'new_mutation_lines', 'mutation_score', 'new_mutation_total'];
const MUTATION_DOMAIN = 'Mutation Analysis';

type Params = Record<string, string | number | undefined>;
interface RawMeasure { metric: string; value?: string; period?: { value?: string } }

export function toMeasureMap(measures: RawMeasure[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const m of measures) {
    const raw = m.value ?? m.period?.value;
    if (raw === undefined) continue;
    const n = Number.parseFloat(raw);
    if (!Number.isNaN(n)) out[m.metric] = n;
  }
  return out;
}

export function parseOperator(message: string): string {
  const a = /detect the (\S+) mutation/.exec(message);
  if (a) return a[1];
  const b = /\((\S+) mutant not executed\)/.exec(message);
  return b ? b[1] : '';
}

class HttpError extends Error {
  constructor(public status: number, path: string) {
    super(`HTTP ${status} ${path}`);
  }
}

export class SonarApi implements DataSource {
  private cache = new Map<string, { at: number; value: Promise<unknown> }>();
  private active = 0;
  private queue: Array<() => void> = [];

  constructor(
    private fetchFn: typeof fetch = (...args) => fetch(...args),
    private now: () => number = Date.now,
    private baseUrl: string = sonarBase(),
  ) {}

  clearCache(): void {
    this.cache.clear();
  }

  /** Counting semaphore with direct hand-off, so the cap is never exceeded. */
  private async slot<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= MAX_CONCURRENCY) await new Promise<void>((resolve) => this.queue.push(resolve));
    else this.active++;
    try {
      return await fn();
    } finally {
      const next = this.queue.shift();
      if (next) next();
      else this.active--;
    }
  }

  private get<T>(path: string, params: Params): Promise<T> {
    const qs = Object.entries(params)
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
      .join('&');
    const url = `${this.baseUrl}${path}?${qs}`;
    const hit = this.cache.get(url);
    if (hit && this.now() - hit.at < CACHE_TTL_MS) return hit.value as Promise<T>;
    const value = this.slot(async () => {
      const res = await this.fetchFn(url, { credentials: 'same-origin' });
      if (!res.ok) throw new HttpError(res.status, path);
      return (await res.json()) as T;
    });
    this.cache.set(url, { at: this.now(), value });
    value.catch(() => this.cache.delete(url));
    return value;
  }

  private async all<T, R>(path: string, params: Params, pick: (r: R) => T[]): Promise<T[]> {
    const out: T[] = [];
    for (let p = 1; ; p++) {
      if (p > MAX_PAGES) throw new Error(`${path}: more than ${MAX_PAGES} pages, the list does not end`);
      const r = await this.get<R & { paging?: { total?: number } }>(path, { ...params, ps: PAGE_SIZE, p });
      const items = pick(r);
      out.push(...items);
      const total = r.paging?.total ?? out.length;
      if (items.length === 0 || out.length >= total) break;
    }
    return out;
  }

  async listProjects(): Promise<ProjectRef[]> {
    const items = await this.all<{ key: string; name: string }, { components: { key: string; name: string }[] }>(
      '/api/components/search', { qualifiers: 'TRK' }, (r) => r.components ?? []);
    return items.map((c) => ({ key: c.key, name: c.name }));
  }

  /**
   * Sonar Portfolios (Enterprise Edition and higher) with every project they contain, sub-portfolios included.
   * Which web API call answers differs by Sonar version, so each step tries the known calls in turn. A server without
   * Portfolios, or a user who may not see them, gives []. Never rejects: the overview then lists every component under
   * "No portfolio".
   */
  async listPortfolios(): Promise<PortfolioRef[]> {
    try {
      // components/search lists every portfolio the viewer may see. views/list can answer with a part of them (it
      // listed 1 of 49 on a production server), so it is only the fallback.
      const portfolios = await this.firstThatWorks<Array<{ key: string; name: string }>>([
        () => this.all<{ key: string; name: string }, { components?: Array<{ key: string; name: string }> }>(
          '/api/components/search', { qualifiers: 'VW' }, (r) => r.components ?? []),
        async () => (await this.get<{ views?: Array<{ key: string; name: string; qualifier?: string }> }>('/api/views/list', {}))
          .views?.filter((v) => (v.qualifier ?? 'VW') === 'VW').map((v) => ({ key: v.key, name: v.name })) ?? [],
      ]);
      return await Promise.all(portfolios.map(async (p) => ({ key: p.key, name: p.name, projectKeys: await this.portfolioProjects(p.key) })));
    } catch {
      return [];
    }
  }

  /** Keys of the projects in a portfolio. A portfolio lists a project as a reference: `refKey` is the project's own key. */
  private async portfolioProjects(portfolioKey: string): Promise<string[]> {
    type Comp = { key: string; refKey?: string };
    const comps = await this.firstThatWorks<Comp[]>([
      () => this.all<Comp, { components?: Comp[] }>('/api/components/tree', { component: portfolioKey, qualifiers: 'TRK', strategy: 'all' }, (r) => r.components ?? []),
      () => this.all<Comp, { components?: Comp[] }>('/api/measures/component_tree',
        { component: portfolioKey, qualifiers: 'TRK', strategy: 'all', metricKeys: 'ncloc' }, (r) => r.components ?? []),
    ]);
    return [...new Set(comps.map((c) => c.refKey ?? c.key))];
  }

  async loadPortfolioBreakdown(portfolioKey: string, metricKeys: string[]): Promise<PortfolioBreakdown> {
    type Comp = { key: string; name: string; refKey?: string; measures?: RawMeasure[] };
    const rows = new Map<string, { key: string; name: string; measures: Record<string, number> }>();
    // component_tree takes at most 15 metric keys per call.
    for (let i = 0; i < metricKeys.length; i += 15) {
      const comps = await this.all<Comp, { components?: Comp[] }>('/api/measures/component_tree',
        { component: portfolioKey, qualifiers: 'TRK', strategy: 'all', metricKeys: metricKeys.slice(i, i + 15).join(',') },
        (r) => r.components ?? []);
      for (const c of comps) {
        const key = c.refKey ?? c.key; // a portfolio lists a project as a reference
        const row = rows.get(key) ?? { key, name: c.name, measures: {} };
        Object.assign(row.measures, toMeasureMap(c.measures ?? []));
        rows.set(key, row);
      }
    }
    let name = portfolioKey;
    try {
      name = (await this.get<{ component?: { name?: string } }>('/api/components/show', { component: portfolioKey })).component?.name ?? name;
    } catch {
      // the title falls back to the key
    }
    return { name, rows: [...rows.values()] };
  }

  /** Runs the attempts in order and returns the first result; throws the last error when all fail. */
  private async firstThatWorks<T>(attempts: Array<() => Promise<T>>): Promise<T> {
    let last: unknown = new Error('no attempt');
    for (const attempt of attempts) {
      try {
        return await attempt();
      } catch (e) {
        last = e;
      }
    }
    throw last;
  }

  private async pullRequests(projectKey: string): Promise<PullRequestRef[]> {
    const r = await this.get<{ pullRequests?: Array<{ key: string; title?: string; branch?: string; base?: string; target?: string; analysisDate?: string }> }>(
      '/api/project_pull_requests/list', { project: projectKey });
    // Sonar sends offsets like +0000, which is not ISO 8601 and not parseable in every browser.
    return (r.pullRequests ?? []).map((p) => ({
      key: p.key, title: p.title ?? '', branch: p.branch ?? '', base: p.base ?? p.target ?? '',
      analysisDate: (p.analysisDate ?? '').replace(/([+-]\d{2})(\d{2})$/, '$1:$2'),
    }));
  }

  private async rawMeasures(component: string, prKey: string, keys: string[]): Promise<RawMeasure[]> {
    const r = await this.get<{ component?: { measures?: RawMeasure[] } }>('/api/measures/component', {
      component, pullRequest: prKey, metricKeys: keys.join(','),
    });
    return r.component?.measures ?? [];
  }

  private async measures(component: string, prKey: string, keys: string[]): Promise<Record<string, number>> {
    return toMeasureMap(await this.rawMeasures(component, prKey, keys));
  }

  private async prResult(projectKey: string, pr: PullRequestRef): Promise<PrResult> {
    let raw: RawMeasure[] = [];
    try {
      raw = await this.rawMeasures(projectKey, pr.key, PR_METRICS);
    } catch (e) {
      if (!(e instanceof HttpError && e.status === 404)) throw e; // no analysis data for this PR: treat as no data
    }
    const measures = toMeasureMap(raw);
    const score = measures.new_mutation_score ?? null;
    const hasData = Object.keys(measures).some((k) => k.includes('mutation'));
    const hasThreshold = measures.mutation_threshold !== undefined;
    return {
      pr, hasData, score, measures,
      scoreBefore: measures.new_mutation_score_before ?? null,
      durationSec: measures.mutation_run_duration ?? null,
      threshold: hasThreshold ? measures.mutation_threshold : DEFAULT_THRESHOLD,
      thresholdAssumed: !hasThreshold,
    };
  }

  async loadProject(project: ProjectRef): Promise<ProjectResult> {
    try {
      // Skip pull requests the pages never show: it saves one request each.
      const prs = (await this.pullRequests(project.key)).filter((p) => {
        const age = (this.now() - new Date(p.analysisDate).getTime()) / 86_400_000;
        return Number.isNaN(age) || age <= WINDOW_DAYS;
      });
      const results = await Promise.all(prs.map((p) => this.prResult(project.key, p)));
      // The gate and the whole-project numbers are only shown for components with mutation data.
      const [gate, main] = results.some((r) => r.hasData)
        ? await Promise.all([this.gate(project.key), this.mainMeasures(project.key)])
        : [null, null];
      return { project, prs: results, error: null, gate, main };
    } catch (e) {
      return { project, prs: [], error: e instanceof Error ? e.message : String(e) };
    }
  }

  /**
   * The project's quality gate and its mutation conditions. Null when it cannot be read (no permission, an old server):
   * the page then says "unknown", never "not gated".
   */
  private async gate(projectKey: string): Promise<ProjectGate | null> {
    try {
      const g = (await this.get<{ qualityGate?: { name: string; default?: boolean } }>('/api/qualitygates/get_by_project', { project: projectKey })).qualityGate;
      if (!g) return null;
      const detail = await this.get<{ conditions?: Array<{ metric: string; op: string; error: string }> }>('/api/qualitygates/show', { name: g.name });
      // LT: the gate fails when the score is below `error`, so `error` is the lowest score that passes.
      const min = (metric: string) => {
        const c = (detail.conditions ?? []).find((x) => x.metric === metric && x.op === 'LT');
        const n = c ? Number.parseFloat(c.error) : Number.NaN;
        return Number.isNaN(n) ? null : { min: n };
      };
      return { name: g.name, isDefault: g.default === true, newCode: min('new_mutation_score'), overall: min('mutation_score') };
    } catch {
      return null;
    }
  }

  /** Main-branch measures of the whole project. Null when there is no main analysis or no permission. */
  private async mainMeasures(projectKey: string): Promise<Record<string, number> | null> {
    try {
      const r = await this.get<{ component?: { measures?: RawMeasure[] } }>('/api/measures/component', { component: projectKey, metricKeys: MAIN_METRICS.join(',') });
      return toMeasureMap(r.component?.measures ?? []);
    } catch {
      return null;
    }
  }

  async loadPullRequest(projectKey: string, prKey: string): Promise<PrResult | null> {
    const pr = (await this.pullRequests(projectKey)).find((p) => p.key === prKey);
    return pr ? this.prResult(projectKey, pr) : null;
  }

  async loadScoreHistory(projectKey: string, branch?: string): Promise<ScorePoint[] | null> {
    type Point = { date?: string; value?: string };
    try {
      const points = await this.all<Point, { measures?: Array<{ history?: Point[] }> }>(
        '/api/measures/search_history', { component: projectKey, branch, metrics: 'mutation_score' }, (r) => r.measures?.[0]?.history ?? []);
      return points
        .map((p) => ({ date: (p.date ?? '').replace(/([+-]\d{2})(\d{2})$/, '$1:$2'), score: Number.parseFloat(p.value ?? '') }))
        .filter((p) => !Number.isNaN(p.score) && !Number.isNaN(new Date(p.date).getTime()))
        // Sonar answers oldest first; the sort keeps the line right if a server does not.
        .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
    } catch {
      return null;
    }
  }

  async loadFiles(projectKey: string, prKey: string): Promise<FileRow[]> {
    type Comp = { key: string; path?: string; name?: string; language?: string; measures?: RawMeasure[] };
    const comps = await this.all<Comp, { components: Comp[] }>(
      '/api/measures/component_tree',
      { component: projectKey, pullRequest: prKey, qualifiers: 'FIL', metricKeys: FILE_METRICS.join(',') },
      (r) => r.components ?? []);
    const rows: FileRow[] = [];
    for (const c of comps) {
      const m = toMeasureMap(c.measures ?? []);
      if (m.new_mutation_total === undefined && m.new_mutation_score === undefined) continue;
      rows.push({
        fileKey: c.key, path: c.path ?? c.name ?? c.key, language: c.language ?? '',
        score: m.new_mutation_score ?? null, alive: m.new_mutation_alive ?? null,
        changedLines: m.new_mutation_lines ?? null, wholeFileScore: m.mutation_score ?? null,
      });
    }
    return rows;
  }

  async loadSurvivors(projectKey: string, prKey: string): Promise<SurvivorRow[]> {
    type Issue = { component: string; line?: number; rule: string; message?: string };
    const paths = new Map<string, string>();
    const issues = await this.all<Issue, { issues: Issue[]; components?: Array<{ key: string; path?: string }> }>(
      '/api/issues/search',
      { components: projectKey, pullRequest: prKey, rules: SURVIVOR_RULES, resolved: 'false' },
      (r) => {
        for (const c of r.components ?? []) if (c.path) paths.set(c.key, c.path);
        return r.issues ?? [];
      });
    return issues
      .filter((i) => i.line !== undefined)
      .map((i): SurvivorRow => ({
        fileKey: i.component,
        path: paths.get(i.component) ?? i.component,
        line: i.line as number,
        status: i.rule.endsWith(':no-coverage') ? 'NO_COVERAGE' : 'SURVIVED',
        operator: parseOperator(i.message ?? ''),
      }))
      .sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line);
  }

  async loadMetrics(): Promise<MetricInfo[]> {
    const r = await this.all<{ key: string; name: string; description?: string; type: string; domain?: string }, { metrics: Array<{ key: string; name: string; description?: string; type: string; domain?: string }> }>(
      '/api/metrics/search', {}, (x) => x.metrics ?? []);
    return r.filter((m) => m.domain === MUTATION_DOMAIN).map((m) => ({ key: m.key, name: m.name, description: m.description ?? '', type: m.type }));
  }

  async loadAllMeasures(projectKey: string, prKey: string, metricKeys: string[]): Promise<Record<string, number>> {
    const out: Record<string, number> = {};
    for (let i = 0; i < metricKeys.length; i += MAX_METRIC_KEYS) {
      Object.assign(out, await this.measures(projectKey, prKey, metricKeys.slice(i, i + MAX_METRIC_KEYS)));
    }
    return out;
  }
}
