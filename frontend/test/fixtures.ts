import type { DataSource, PortfolioBreakdown, PortfolioRef, FileRow, MetricInfo, PrResult, ProjectGate, ProjectRef, ProjectResult, ScorePoint, SurvivorRow } from '../src/types';

export const NOW = new Date('2026-10-05T12:00:00Z');

export function hoursAgo(h: number): string {
  return new Date(NOW.getTime() - h * 3_600_000).toISOString();
}

export function makePr(key: string, over: Partial<PrResult> & { hours?: number; title?: string } = {}): PrResult {
  const { hours = 3, title = `PR ${key}`, ...rest } = over;
  return {
    pr: { key, title, branch: `feature/${key}`, base: 'main', analysisDate: hoursAgo(hours) },
    hasData: true,
    score: 85,
    scoreBefore: null,
    durationSec: null,
    threshold: 80,
    thresholdAssumed: false,
    measures: { new_mutation_score: 85, new_mutation_total: 40, new_mutation_killed: 34, new_mutation_survived: 4, new_mutation_no_coverage: 2 },
    ...rest,
  };
}

export function noData(key: string, hours = 3): PrResult {
  return makePr(key, { hours, hasData: false, score: null, measures: {} });
}

/** A PR the agent improved: `before` -> `after`, taking `sec` seconds. */
export function improved(key: string, before: number, after: number, sec: number, over: Partial<PrResult> & { hours?: number; title?: string } = {}): PrResult {
  return makePr(key, { score: after, scoreBefore: before, durationSec: sec, measures: { new_mutation_score: after, new_mutation_total: 40, new_mutation_killed: 34, new_mutation_survived: 4, new_mutation_no_coverage: 2 }, ...over });
}

export class FakeData implements DataSource {
  calls: string[] = [];
  portfolios: PortfolioRef[] = [];
  constructor(
    public projects: ProjectResult[],
    public files: Record<string, FileRow[]> = {},
    public survivors: Record<string, SurvivorRow[]> = {},
    public metrics: MetricInfo[] = [],
    public allMeasures: Record<string, number> = {},
  ) {}
  async listProjects(): Promise<ProjectRef[]> {
    this.calls.push('listProjects');
    return this.projects.map((p) => p.project);
  }
  async listPortfolios(): Promise<PortfolioRef[]> {
    this.calls.push('listPortfolios');
    return this.portfolios;
  }
  breakdown: PortfolioBreakdown = { name: 'Team', rows: [] };
  async loadPortfolioBreakdown(portfolioKey: string, metricKeys: string[]): Promise<PortfolioBreakdown> {
    this.calls.push(`loadPortfolioBreakdown:${portfolioKey}:${metricKeys.length}`);
    return this.breakdown;
  }
  async loadProject(project: ProjectRef): Promise<ProjectResult> {
    this.calls.push(`loadProject:${project.key}`);
    return this.projects.find((p) => p.project.key === project.key)!;
  }
  async loadPullRequest(projectKey: string, prKey: string): Promise<PrResult | null> {
    const p = this.projects.find((x) => x.project.key === projectKey);
    return p?.prs.find((r) => r.pr.key === prKey) ?? null;
  }
  /** Score history per branch; the key is the branch name, '' for the main branch. null: the history cannot be read. */
  history: Record<string, ScorePoint[] | null> = {};
  async loadScoreHistory(projectKey: string, branch?: string): Promise<ScorePoint[] | null> {
    this.calls.push(`loadScoreHistory:${projectKey}:${branch ?? ''}`);
    const key = branch ?? '';
    return key in this.history ? this.history[key] : [];
  }
  async loadFiles(projectKey: string, prKey: string): Promise<FileRow[]> {
    return this.files[`${projectKey}#${prKey}`] ?? [];
  }
  async loadSurvivors(projectKey: string, prKey: string): Promise<SurvivorRow[]> {
    return this.survivors[`${projectKey}#${prKey}`] ?? [];
  }
  async loadMetrics(): Promise<MetricInfo[]> {
    return this.metrics;
  }
  async loadAllMeasures(): Promise<Record<string, number>> {
    return this.allMeasures;
  }
  clearCache(): void {
    this.calls.push('clearCache');
  }
}

export function project(key: string, prs: PrResult[], error: string | null = null, extra: Partial<ProjectResult> = {}): ProjectResult {
  return { project: { key, name: key }, prs, error, ...extra };
}

/** A quality gate with the given mutation conditions (the lowest score that passes), or none. */
export function gate(name: string, newCode: number | null, overall: number | null = null, isDefault = false): ProjectGate {
  return { name, isDefault, newCode: newCode === null ? null : { min: newCode }, overall: overall === null ? null : { min: overall } };
}

/** Main-branch measures of a whole project: Sonar's coverage inputs, and the mutation inputs when `mutation` is given. */
export function mainMeasures(lines: number, uncovered: number, mutation?: { killed: number; total: number; lines: number; ncloc: number }): Record<string, number> {
  return {
    lines_to_cover: lines, uncovered_lines: uncovered, conditions_to_cover: 0, uncovered_conditions: 0,
    ...(mutation ? { mutation_killed: mutation.killed, mutation_total: mutation.total, mutation_lines: mutation.lines, ncloc: mutation.ncloc } : {}),
  };
}
