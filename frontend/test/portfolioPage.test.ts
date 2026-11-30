import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderPortfolioPage } from '../src/ui/portfolioPage';
import { FakeData, NOW, improved, noData, project } from './fixtures';

let root: HTMLElement;
beforeEach(() => {
  document.body.innerHTML = '<div id="r"></div>';
  root = document.getElementById('r')!;
});

const ready = () => vi.waitFor(() => expect(root.querySelector('table')).not.toBeNull());
const projects = () => [...root.querySelectorAll('tbody tr[data-project]')].map((r) => r.getAttribute('data-project'));
const cell = (key: string, col: string) => root.querySelector(`tr[data-project="${key}"] [data-col="${col}"]`)?.textContent ?? '';
const total = (col: string) => root.querySelector(`tr[data-row="total"] [data-col="${col}"]`)?.textContent ?? '';

function sample(): FakeData {
  const d = new FakeData([]);
  d.breakdown = {
    name: 'APQ',
    rows: [
      // big project, no mutation data at all
      { key: 'big', name: 'Big', measures: { lines_to_cover: 900, uncovered_lines: 90, ncloc: 10000 } },
      // small project with mutation data: 1% of its code mutation tested
      { key: 'small', name: 'Small', measures: { lines_to_cover: 100, uncovered_lines: 10, ncloc: 1000, mutation_lines: 10, mutation_killed: 9, mutation_total: 10, mutation_survived: 1, mutation_no_coverage: 0 } },
    ],
  };
  return d;
}

describe('portfolio breakdown page', () => {
  it('asks for the registry measures of the portfolio and titles the page with its name', async () => {
    const d = sample();
    await renderPortfolioPage(root, d, 'APQ');
    await ready();
    expect(d.calls.find((c) => c.startsWith('loadPortfolioBreakdown:APQ:'))).toBeDefined();
    expect(root.querySelector('h1')?.textContent).toBe('Mutation breakdown - APQ');
  });

  it('shows a row per project and a weighted total', async () => {
    await renderPortfolioPage(root, sample(), 'APQ');
    await ready();
    expect(projects()).toEqual(['big', 'small']);
    expect(total('coverage')).toBe('90.0%'); // (1000 - 100) / 1000, not the mean of two 90% projects by chance
    expect(total('score')).toBe('90.0%'); // 9 / 10: only one project has mutation data
    expect(total('reach')).toBe('0.1%'); // 10 mutation tested lines of 11,000
    expect(root.querySelector('tr[data-row="total"] td')?.textContent).toBe('Portfolio total (2 projects)');
  });

  it('shows - for a project with no mutation data, never 0', async () => {
    await renderPortfolioPage(root, sample(), 'APQ');
    await ready();
    expect(cell('big', 'score')).toBe('-');
    expect(cell('big', 'survived')).toBe('-');
    expect(cell('big', 'coverage')).toBe('90.0%');
  });

  it('greys out a mutation score whose reach is under 5% and says why', async () => {
    await renderPortfolioPage(root, sample(), 'APQ');
    await ready();
    const score = root.querySelector('tr[data-project="small"] [data-col="score"]')!;
    expect(score.classList.contains('md-dim')).toBe(true);
    expect(score.getAttribute('title')).toContain('Only 1.0% of the code is mutation tested');
    expect(root.querySelector('tr[data-project="small"] [data-col="coverage"]')!.classList.contains('md-dim')).toBe(false);
  });

  it('does not grey the score when the reach is high', async () => {
    const d = sample();
    d.breakdown.rows[1].measures.mutation_lines = 500;
    await renderPortfolioPage(root, d, 'APQ');
    await ready();
    expect(root.querySelector('tr[data-project="small"] [data-col="score"]')!.classList.contains('md-dim')).toBe(false);
  });

  it('switches to new code: new coverage columns, and - for mutation measures that exist only for overall code', async () => {
    const d = sample();
    d.breakdown.rows[0].measures.new_lines_to_cover = 50;
    d.breakdown.rows[0].measures.new_uncovered_lines = 5;
    await renderPortfolioPage(root, d, 'APQ');
    await ready();
    (root.querySelector('[data-scope="new"]') as HTMLElement).click();
    expect(cell('big', 'coverage')).toBe('90.0%');
    expect(cell('small', 'coverage')).toBe('-');
    expect(cell('small', 'score')).toBe('-');
    expect(root.querySelector('[data-scope="new"]')!.classList.contains('on')).toBe(true);
  });

  it('sorts by a column; a project with no value stays last in both directions', async () => {
    await renderPortfolioPage(root, sample(), 'APQ');
    await ready();
    const th = () => root.querySelector('th[data-sort="score"]') as HTMLElement;
    th().click();
    expect(projects()).toEqual(['small', 'big']);
    th().click();
    expect(projects()).toEqual(['small', 'big']);
    (root.querySelector('th[data-sort="name"]') as HTMLElement).click();
    expect(projects()).toEqual(['big', 'small']);
  });

  it('says so when the portfolio has no projects, and when it cannot be read', async () => {
    const d = new FakeData([]);
    await renderPortfolioPage(root, d, 'APQ');
    expect(root.textContent).toContain('no projects you may see');
    const bad = new FakeData([]);
    bad.loadPortfolioBreakdown = async () => { throw new Error('HTTP 403'); };
    await renderPortfolioPage(root, bad, 'APQ');
    expect(root.querySelector('.md-fail')?.textContent).toContain('HTTP 403');
  });
});

/** A portfolio like CXIA on sonartest: coverage on main for every project, mutation data only on one project's pull request. */
function cxia(): FakeData {
  const d = new FakeData([
    project('sidekick', [improved('24', 70, 100, 600, { hours: 24 * 20 })]),
    project('billing', [noData('5')]),
    project('idle', []),
  ]);
  d.breakdown = {
    name: 'CXIA',
    rows: ['sidekick', 'billing', 'idle'].map((k) => ({ key: k, name: k, measures: { lines_to_cover: 100, uncovered_lines: 10, conditions_to_cover: 20, uncovered_conditions: 10, ncloc: 400 } })),
  };
  return d;
}
const mountCxia = async (d = cxia()) => { await renderPortfolioPage(root, d, 'CXIA', () => NOW); return d; };
const prRows = () => [...root.querySelectorAll('tbody tr[data-project]')].map((r) => r.getAttribute('data-project'));

describe('pull request data on the portfolio page (mutation lives on pull requests, not on main)', () => {
  it('tells the manager why the main-branch mutation columns are empty, and links to the pull request view', async () => {
    await mountCxia();
    expect(root.querySelector('[data-note="no-main-mutation"]')?.textContent).toContain('No project here has mutation data on its main branch');
    (root.querySelector('[data-action="to-prs"]') as HTMLElement).click();
    expect(root.querySelector('[data-scope="prs"]')!.classList.contains('on')).toBe(true);
  });

  it('shows the adoption summary: how many active projects use mutation testing', async () => {
    await mountCxia();
    const card = root.querySelector('[data-card="adoption"]')!;
    expect(card.textContent).toContain('1 of 2 active components use mutation testing'); // sidekick uses it, billing is active without data, idle has no PR
    expect(card.textContent).not.toContain('partial');
  });

  it('marks the adoption numbers partial while the pull requests are still loading', async () => {
    const d = cxia();
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const orig = d.loadProject.bind(d);
    d.loadProject = async (p) => { await gate; return orig(p); };
    const done = renderPortfolioPage(root, d, 'CXIA', () => NOW);
    await vi.waitFor(() => expect(root.querySelector('[data-card="adoption"]')?.textContent).toContain('partial - still loading'));
    release();
    await done;
    expect(root.querySelector('[data-card="adoption"]')?.textContent).not.toContain('partial');
  });

  it('lists only the projects with mutation data on a pull request, with the latest pull request and its numbers', async () => {
    await mountCxia();
    (root.querySelector('[data-scope="prs"]') as HTMLElement).click();
    expect(prRows()).toEqual(['sidekick']);
    const cell = (c: string) => root.querySelector(`tr[data-project="sidekick"] [data-col="${c}"]`)?.textContent ?? '';
    expect(cell('pr')).toBe('#24');
    expect(cell('before')).toBe('70.0%');
    expect(cell('after')).toBe('100.0%');
    expect(cell('prs')).toBe('1');
    expect(root.querySelector('[data-note="hidden"]')?.textContent).toContain('2 of 3 projects have no pull request with mutation data');
    expect(root.querySelector('[data-note="hidden"]')?.textContent).toContain('are not listed');
  });

  it('the total is the score of all the latest pull requests together (killed / total), not an average', async () => {
    const d = new FakeData([
      project('a', [improved('1', 40, 90, 60, { measures: { new_mutation_score: 90, new_mutation_total: 100, new_mutation_killed: 90, new_mutation_survived: 10, new_mutation_no_coverage: 0 } })]),
      project('b', [improved('2', 40, 50, 60, { measures: { new_mutation_score: 50, new_mutation_total: 10, new_mutation_killed: 5, new_mutation_survived: 5, new_mutation_no_coverage: 0 } })]),
    ]);
    d.breakdown = { name: 'T', rows: ['a', 'b'].map((k) => ({ key: k, name: k, measures: { lines_to_cover: 10, uncovered_lines: 0 } })) };
    await renderPortfolioPage(root, d, 'T', () => NOW);
    (root.querySelector('[data-scope="prs"]') as HTMLElement).click();
    expect(root.querySelector('tr[data-row="total"] [data-col="after"]')?.textContent).toBe('86.4%'); // 95 / 110, not (90 + 50) / 2
    expect(root.querySelector('tr[data-row="total"] [data-col="survived"]')?.textContent).toBe('15');
  });

  it('says so when no project has a pull request with mutation data', async () => {
    const d = new FakeData([project('a', [noData('1')])]);
    d.breakdown = { name: 'T', rows: [{ key: 'a', name: 'a', measures: { lines_to_cover: 10, uncovered_lines: 0 } }] };
    await renderPortfolioPage(root, d, 'T', () => NOW);
    (root.querySelector('[data-scope="prs"]') as HTMLElement).click();
    expect(root.querySelector('[data-note="no-pr-data"]')).not.toBeNull();
  });

  it('a project that cannot be loaded is not counted as active, and does not stop the page', async () => {
    const d = cxia();
    const orig = d.loadProject.bind(d);
    d.loadProject = async (p) => { if (p.key === 'billing') throw new Error('HTTP 500'); return orig(p); };
    await mountCxia(d);
    expect(root.querySelector('[data-card="adoption"]')?.textContent).toContain('1 of 1 active components use mutation testing');
  });

  it('does not show the "no main mutation" note when a project has main-branch mutation data', async () => {
    const d = cxia();
    d.breakdown.rows[0].measures.mutation_total = 10;
    await mountCxia(d);
    expect(root.querySelector('[data-note="no-main-mutation"]')).toBeNull();
  });
});

