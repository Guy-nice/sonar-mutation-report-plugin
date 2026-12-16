import { describe, expect, it } from 'vitest';
import {
  BANDS, adoption, bandLabel, bandOf, change, distribution, gateScoreText, gateStatus, prGateStatus, groupByPortfolio, hasBefore, isLive, lastUpdated,
  inWindow, isFailing, isNoPrAnalysis, isOpen, isPassing, mean, overallOf, round1, scoreAxis, scoreChanges, sortFilesWeakestFirst, spreadLabels, sortProjects, summarizeOverview, summarizeProject, timeTicks, wasPassing,
} from '../src/model';
import type { FileRow, PortfolioRef } from '../src/types';
import { NOW, gate, improved, mainMeasures, makePr, noData, project } from './fixtures';

describe('isFailing / isPassing', () => {
  it('score below threshold fails', () => {
    expect(isFailing(makePr('1', { score: 79.9 }))).toBe(true);
    expect(isPassing(makePr('1', { score: 79.9 }))).toBe(false);
  });
  it('score equal to the threshold passes', () => {
    expect(isFailing(makePr('1', { score: 80 }))).toBe(false);
    expect(isPassing(makePr('1', { score: 80 }))).toBe(true);
  });
  it('no data and null score are neither failing nor passing', () => {
    expect(isFailing(noData('1'))).toBe(false);
    expect(isPassing(noData('1'))).toBe(false);
    const nullScore = makePr('2', { score: null });
    expect(isFailing(nullScore)).toBe(false);
    expect(isPassing(nullScore)).toBe(false);
  });
});

describe('windows', () => {
  it('30 day window', () => {
    expect(inWindow(makePr('1', { hours: 24 * 29 }), NOW)).toBe(true);
    expect(inWindow(makePr('1', { hours: 24 * 31 }), NOW)).toBe(false);
  });
  it('future analysis dates (clock skew) count as in window and open', () => {
    expect(inWindow(makePr('1', { hours: -2 }), NOW)).toBe(true);
    expect(isOpen(makePr('1', { hours: -2 }), NOW)).toBe(true);
  });
  it('open means analyzed in the last 7 days', () => {
    expect(isOpen(makePr('1', { hours: 24 * 6 }), NOW)).toBe(true);
    expect(isOpen(makePr('1', { hours: 24 * 8 }), NOW)).toBe(false);
  });
});

describe('PRs with data but no score', () => {
  it('count as adopted; a scoreless newest PR is still the component row, with null scores', () => {
    const scoreless = makePr('2', { score: null, hours: 1 });
    const s = summarizeProject(project('p', [makePr('1', { score: 90, hours: 5 }), scoreless]), NOW);
    expect(s.withData).toBe(2);
    expect(s.scanned?.pr.key).toBe('2');
    expect(s.after).toBeNull();
  });
});

describe('isNoPrAnalysis', () => {
  it('recognizes a 404 on the pull request list endpoint only', () => {
    expect(isNoPrAnalysis('HTTP 404 /api/project_pull_requests/list')).toBe(true);
    expect(isNoPrAnalysis('HTTP 403 /api/project_pull_requests/list')).toBe(false);
    expect(isNoPrAnalysis('HTTP 404 /api/measures/component')).toBe(false);
    expect(isNoPrAnalysis(null)).toBe(false);
  });
});

describe('mean', () => {
  it('averages, and is null for nothing', () => {
    expect(mean([1, 2, 6])).toBe(3);
    expect(mean([])).toBeNull();
  });
});

describe('before and after the agent', () => {
  it('change is after minus before; both must be known', () => {
    expect(change(improved('1', 58, 67, 60))).toBe(9);
    expect(change(improved('1', 70, 66, 60))).toBe(-4);
    expect(change(makePr('1'))).toBeNull();
    expect(change(improved('1', 50, 60, 60, { score: null }))).toBeNull();
    expect(hasBefore(noData('1'))).toBe(false);
  });
  it('change uses the one-decimal values shown: no improvement is +0.0, a 56.25 tie rounds like Sonar', () => {
    expect(change(improved('1', 56.25, 56.3, 1))).toBe(0);
    expect(change(improved('1', 62.5, 87.5, 1))).toBe(25);
    expect(change(improved('1', 43.75, 68.8, 1))).toBe(25);
    expect(change(improved('1', 70.04, 69.96, 1))).toBe(0);
    expect(round1(56.25)).toBe(56.3);
    expect(round1(0.05)).toBe(0.1);
  });
  it('was passing compares the first score with the threshold, at the edge too', () => {
    expect(wasPassing(improved('1', 80, 90, 1))).toBe(true);
    expect(wasPassing(improved('1', 79.9, 90, 1))).toBe(false);
    expect(wasPassing(makePr('1'))).toBe(false);
  });
});

describe('scoreChanges: the analyses of a branch where its score changed', () => {
  const at = (...scores: number[]) => scores.map((score, i) => ({ date: `2026-09-${String(10 + i).padStart(2, '0')}T08:00:00Z`, score }));

  it('gives the first analysis and each one with another score than the one before', () => {
    expect(scoreChanges(at(77.8, 77.8, 88.1, 88.1, 77.8))).toEqual([0, 2, 4]);
    expect(scoreChanges(at(61))).toEqual([0]);
    expect(scoreChanges([])).toEqual([]);
  });

  it('compares the one-decimal values shown: 88.14 after 88.1 is no change, 88.15 is', () => {
    expect(scoreChanges(at(88.1, 88.14))).toEqual([0]);
    expect(scoreChanges(at(88.1, 88.15))).toEqual([0, 1]);
  });
});

describe('scoreAxis: the range of the score axis of a line', () => {
  const at = (...scores: number[]) => scores.map((score, i) => ({ date: `2026-09-${String(10 + i).padStart(2, '0')}T08:00:00Z`, score }));

  it('is around the scores on multiples of 10, so a change from 64% to 76% is not flat', () => {
    expect(scoreAxis(at(64.2, 68.5, 71.9, 76.0))).toEqual({ min: 60, max: 80, ticks: [60, 70, 80] });
    expect(scoreAxis(at(50.7, 83.9))).toEqual({ min: 50, max: 90, ticks: [50, 60, 70, 80, 90] });
  });

  it('is at least 20 points wide, so a small change does not fill the chart', () => {
    expect(scoreAxis(at(64, 66))).toMatchObject({ min: 60, max: 80 });
    expect(scoreAxis(at(88.1))).toMatchObject({ min: 80, max: 100 });
    expect(scoreAxis(at(80, 80))).toMatchObject({ min: 70, max: 90 });
  });

  it('stays inside 0 to 100', () => {
    expect(scoreAxis(at(95, 97))).toEqual({ min: 80, max: 100, ticks: [80, 90, 100] });
    expect(scoreAxis(at(100))).toMatchObject({ min: 80, max: 100 });
    expect(scoreAxis(at(0, 3))).toEqual({ min: 0, max: 20, ticks: [0, 10, 20] });
    expect(scoreAxis(at(-5, 130))).toMatchObject({ min: 0, max: 100 });
  });

  it('a long axis is labelled at its two ends and in the middle', () => {
    expect(scoreAxis(at(0, 100)).ticks).toEqual([0, 50, 100]);
    expect(scoreAxis(at(12, 95))).toEqual({ min: 10, max: 100, ticks: [10, 55, 100] });
    expect(scoreAxis([])).toEqual({ min: 0, max: 100, ticks: [0, 50, 100] });
  });
});

describe('spreadLabels: labels that do not print on top of each other', () => {
  it('keeps every label when they are far enough apart', () => {
    expect(spreadLabels([0, 100, 200], [0, 1, 2], 40)).toEqual([0, 1, 2]);
  });

  it('drops a label that is closer than the gap to the one before it', () => {
    expect(spreadLabels([0, 100, 120, 300], [0, 1, 2, 3], 40)).toEqual([0, 1, 3]);
  });

  it('keeps the last label (the score now) and drops the earlier one that is too close to it', () => {
    expect(spreadLabels([0, 200, 220], [0, 1, 2], 40)).toEqual([0, 2]);
    expect(spreadLabels([0, 200, 215, 220], [0, 1, 2, 3], 40)).toEqual([0, 3]);
  });

  it('keeps only the last label when every label is within the gap of it', () => {
    expect(spreadLabels([100, 110], [0, 1], 40)).toEqual([1]);
    expect(spreadLabels([5, 5], [0, 1], 40)).toEqual([1]);
  });

  it('a gap of exactly the minimum is kept', () => {
    expect(spreadLabels([0, 40], [0, 1], 40)).toEqual([0, 1]);
  });

  it('a single or no label stays as it is', () => {
    expect(spreadLabels([10], [0], 40)).toEqual([0]);
    expect(spreadLabels([], [], 40)).toEqual([]);
  });
});

describe('timeTicks: the times of the date labels of a line', () => {
  it('gives the first time, the last time and evenly spaced times between them', () => {
    expect(timeTicks(0, 400)).toEqual([0, 100, 200, 300, 400]);
    expect(timeTicks(0, 100, 3)).toEqual([0, 50, 100]);
  });

  it('gives one time when the analyses do not span any time', () => {
    expect(timeTicks(5, 5)).toEqual([5]);
    expect(timeTicks(9, 3)).toEqual([9]);
  });
});

describe('summarizeProject', () => {
  it('the component row is the most recent PR with data; older and no-data PRs do not count', () => {
    const res = project('p', [
      improved('1', 50, 70, 600, { hours: 2 }),
      improved('2', 60, 90, 300, { hours: 30 }),
      noData('4', 1), // newest, but no mutation data
      makePr('5', { score: 50, hours: 24 * 40 }), // outside the window: ignored
    ]);
    const s = summarizeProject(res, NOW);
    expect(s.total).toBe(3);
    expect(s.withData).toBe(2);
    expect(s.scanned?.pr.key).toBe('1');
    expect(s).toMatchObject({ before: 50, after: 70, change: 20, durationSec: 600 });
    expect(s.scanDate).toBe(res.prs[0].pr.analysisDate);
  });
  it('a PR from an agent that does not report the first score: no before, no change', () => {
    const s = summarizeProject(project('p', [makePr('1', { score: 90 })]), NOW);
    expect(s).toMatchObject({ before: null, after: 90, change: null, durationSec: null });
  });
  it('zero PRs: nulls not zeros', () => {
    const s = summarizeProject(project('p', []), NOW);
    expect(s).toMatchObject({ total: 0, withData: 0, scanned: null, before: null, after: null, change: null, scanDate: null, durationSec: null });
  });
  it('only PRs without data: no scan', () => {
    const s = summarizeProject(project('p', [noData('1'), noData('2')]), NOW);
    expect(s.total).toBe(2);
    expect(s.withData).toBe(0);
    expect(s.scanned).toBeNull();
  });
  it('keeps the error', () => {
    expect(summarizeProject(project('p', [], 'boom'), NOW).error).toBe('boom');
  });
});

describe('summarizeOverview', () => {
  it('counts components with data and ignores errored ones', () => {
    const o = summarizeOverview(
      [
        project('a', [makePr('1', { score: 70 }), makePr('2', { score: 90 })]),
        project('b', [makePr('3', { score: 100 })]),
        project('c', [noData('4')]),
        project('d', [], 'unavailable'),
      ],
      NOW,
    );
    expect(o.projectsWithData).toBe(2);
    expect(o.projectsTotal).toBe(4);
  });
  it('empty input gives zeros', () => {
    expect(summarizeOverview([], NOW)).toEqual({ projectsWithData: 0, projectsTotal: 0 });
  });
});

describe('sortProjects', () => {
  const list = () => [
    summarizeProject(project('beta', [improved('1', 80, 90, 300, { hours: 5 })]), NOW),
    summarizeProject(project('alpha', [improved('2', 40, 60, 900, { hours: 2 })]), NOW),
    summarizeProject(project('gamma', [noData('4')]), NOW),
    summarizeProject(project('delta', [improved('5', 30, 70, 60, { hours: 9 })]), NOW),
  ];
  it('by after, ascending: weakest first, ties by name, no-data components last', () => {
    expect(sortProjects(list(), 'after', 'asc').map((s) => s.key)).toEqual(['alpha', 'delta', 'beta', 'gamma']);
  });
  it('components without data stay last even when descending', () => {
    expect(sortProjects(list(), 'after', 'desc').map((s) => s.key)).toEqual(['beta', 'delta', 'alpha', 'gamma']);
  });
  it('by change, before, time and scan date', () => {
    expect(sortProjects(list(), 'change', 'desc').map((s) => s.key)).toEqual(['delta', 'alpha', 'beta', 'gamma']);
    expect(sortProjects(list(), 'before', 'asc').map((s) => s.key)).toEqual(['delta', 'alpha', 'beta', 'gamma']);
    expect(sortProjects(list(), 'time', 'asc').map((s) => s.key)).toEqual(['delta', 'beta', 'alpha', 'gamma']);
    expect(sortProjects(list(), 'scan', 'desc').map((s) => s.key)).toEqual(['alpha', 'beta', 'delta', 'gamma']);
  });
  it('sorts by name', () => {
    expect(sortProjects(list(), 'name', 'asc').map((s) => s.key)).toEqual(['alpha', 'beta', 'delta', 'gamma']);
  });
  it('does not mutate the input', () => {
    const l = list();
    const before = l.map((s) => s.key);
    sortProjects(l, 'name', 'asc');
    expect(l.map((s) => s.key)).toEqual(before);
  });
});

describe('sortFilesWeakestFirst', () => {
  const f = (path: string, score: number | null): FileRow => ({ fileKey: path, path, language: 'ts', score, alive: 0, changedLines: null, wholeFileScore: null });
  it('ascending score, null scores last', () => {
    expect(sortFilesWeakestFirst([f('a', 80), f('b', null), f('c', 40)]).map((x) => x.path)).toEqual(['c', 'a', 'b']);
  });
});

describe('bandOf', () => {
  it('maps scores to Excellent / Good / Fair / Needs Work at the documented edges', () => {
    expect(bandOf(90)).toBe('excellent');
    expect(bandOf(89.9)).toBe('good');
    expect(bandOf(85)).toBe('good');
    expect(bandOf(84.9)).toBe('fair');
    expect(bandOf(75)).toBe('fair');
    expect(bandOf(74.9)).toBe('needs');
    expect(bandOf(0)).toBe('needs');
    expect(BANDS.map((b) => bandLabel(b.band))).toEqual(['Excellent', 'Good', 'Fair', 'Needs Work']);
  });
  it('no score has no band', () => {
    expect(bandOf(null)).toBeNull();
    expect(bandOf(undefined)).toBeNull();
    expect(bandOf(Number.NaN)).toBeNull();
  });
});

describe('distribution', () => {
  it('sums killed, survived, no coverage and the rest across PRs with data', () => {
    const a = makePr('1', { measures: { new_mutation_killed: 10, new_mutation_survived: 3, new_mutation_no_coverage: 2, new_mutation_timed_out: 1 } });
    const b = makePr('2', { measures: { new_mutation_killed: 5, new_mutation_survived: 1, new_mutation_memory_error: 2, new_mutation_unknown: 1 } });
    expect(distribution([a, b, noData('3')])).toEqual({ killed: 15, survived: 4, noCoverage: 2, other: 4, alive: 6, killedPct: (15 / 21) * 100 });
  });
  it('no mutants gives a null share, not NaN', () => {
    expect(distribution([]).killedPct).toBeNull();
    expect(distribution([noData('1')]).alive).toBe(0);
  });
});

describe('lastUpdated', () => {
  it('is the date of the latest analysis', () => {
    expect(lastUpdated([makePr('1', { hours: 100 }), makePr('2', { hours: 3 })])).toBe('2026-10-05');
  });
  it('is null without PRs or with unparseable dates', () => {
    expect(lastUpdated([])).toBeNull();
    const bad = makePr('1');
    bad.pr.analysisDate = 'garbage';
    expect(lastUpdated([bad])).toBeNull();
  });
});

describe('groupByPortfolio and adoption', () => {
  const sum = (key: string, prs: Parameters<typeof project>[1]) => summarizeProject(project(key, prs), NOW);
  const teams: PortfolioRef[] = [
    { key: 'b', name: 'Beta', projectKeys: ['a', 'b'] },
    { key: 'a', name: 'Alpha', projectKeys: ['a'] },
  ];
  const list = () => [sum('a', [improved('1', 40, 60, 60)]), sum('b', [noData('2')]), sum('c', [improved('3', 50, 80, 60)]), sum('d', [])];

  it('portfolios A-Z, a component in several is listed under each, those in none go last under null', () => {
    expect(groupByPortfolio(list(), teams).map((g) => [g.portfolio, g.rows.map((s) => s.key)]))
      .toEqual([['Alpha', ['a']], ['Beta', ['a', 'b']], [null, ['c', 'd']]]);
  });
  it('keeps the input order inside a group', () => {
    expect(groupByPortfolio([sum('b', []), sum('a', [])], [{ key: 'x', name: 'X', projectKeys: ['a', 'b'] }])[0].rows.map((s) => s.key)).toEqual(['b', 'a']);
  });
  it('no portfolios at all: one group of everything under null', () => {
    expect(groupByPortfolio(list(), []).map((g) => [g.portfolio, g.rows.length])).toEqual([[null, 4]]);
  });
  it('live = no error and at least one PR with data in the window', () => {
    expect(list().map(isLive)).toEqual([true, false, true, false]);
    expect(isLive(summarizeProject(project('e', [], 'HTTP 500'), NOW))).toBe(false);
    expect(isLive(sum('old', [makePr('1', { hours: 24 * 40 })]))).toBe(false);
  });
  it('adoption: active = a PR in the window, adopted = with data; per portfolio the denominator is its active components', () => {
    const a = adoption(list(), teams);
    expect(a).toMatchObject({ active: 3, adopted: 2 });
    expect(a.pct).toBeCloseTo(66.67, 1);
    expect(a.byPortfolio).toEqual([
      { portfolio: 'Alpha', active: 1, adopted: 1, pct: 100 },
      { portfolio: 'Beta', active: 2, adopted: 1, pct: 50 },
      { portfolio: null, active: 1, adopted: 1, pct: 100 },
    ]);
  });
  it('adoption: nothing active gives null, not 0 or NaN; errored components are not counted', () => {
    expect(adoption([], teams)).toMatchObject({ active: 0, adopted: 0, pct: null, byPortfolio: [] });
    expect(adoption([summarizeProject(project('e', [noData('1')], 'HTTP 500'), NOW)], teams).active).toBe(0);
  });
});

describe('prGateStatus: one pull request against the gate', () => {
  const pr = (score: number | null) => improved('1', 50, 90, 1, { score });
  it('unknown without a gate; not gated without a mutation condition', () => {
    expect(prGateStatus(null, pr(90))).toBe('unknown');
    expect(prGateStatus(gate('Sonar way', null), pr(90))).toBe('not-gated');
  });
  it('pass at the minimum, fail under it; no score or no PR is no data', () => {
    expect(prGateStatus(gate('G', 80), pr(80))).toBe('pass');
    expect(prGateStatus(gate('G', 80), pr(79.9))).toBe('fail');
    expect(prGateStatus(gate('G', 80), pr(null))).toBe('no-data');
    expect(prGateStatus(gate('G', 80), null)).toBe('no-data');
  });
  it('a gate with only the main-branch condition never fails a pull request (Sonar does not check it there)', () => {
    expect(prGateStatus(gate('G', null, 80), pr(10))).toBe('no-data');
  });
});

describe('gateStatus: the real quality gate, mutation conditions only', () => {
  const sum = (prs: Parameters<typeof project>[1], g: ReturnType<typeof gate> | null) => summarizeProject(project('p', prs, null, { gate: g }), NOW);

  it('is unknown when the gate could not be read', () => {
    expect(gateStatus(sum([improved('1', 60, 90, 1)], null))).toBe('unknown');
  });

  it('is not gated when the gate has no mutation condition, whatever the score', () => {
    expect(gateStatus(sum([improved('1', 80, 100, 1)], gate('Sonar way', null, null)))).toBe('not-gated');
  });

  it('passes at exactly the minimum and fails just under it (the gate fails when the score is below)', () => {
    expect(gateStatus(sum([improved('1', 60, 80, 1)], gate('G', 80)))).toBe('pass');
    expect(gateStatus(sum([improved('1', 60, 79.9, 1)], gate('G', 80)))).toBe('fail');
  });

  it('the overall condition is not evaluated on a pull request, as in Sonar (D12)', () => {
    const pr = improved('1', 60, 90, 1, { measures: { new_mutation_score: 90, mutation_score: 60 } });
    expect(gateStatus(sum([pr], gate('G', 80, 70)))).toBe('pass');
    expect(gateStatus(sum([improved('1', 60, 70, 1, { measures: { new_mutation_score: 70, mutation_score: 90 } })], gate('G', 80, 70)))).toBe('fail');
  });

  it('is "no-data" when the gate checks mutation but the last pull request has no score', () => {
    expect(gateStatus(sum([makePr('1', { score: null, measures: {} })], gate('G', 80)))).toBe('no-data');
    expect(gateStatus(sum([noData('1')], gate('G', 80)))).toBe('no-data');
  });

  it('uses the most recent pull request with mutation data', () => {
    const prs = [improved('old', 40, 50, 1, { hours: 100 }), improved('new', 60, 95, 1, { hours: 2 })];
    expect(gateStatus(sum(prs, gate('G', 80)))).toBe('pass');
  });
});

describe('gateScoreText', () => {
  it('names each condition with its lowest passing score', () => {
    expect(gateScoreText(gate('G', 80, 70))).toBe('New code \u2265 80%, Main \u2265 70%');
    expect(gateScoreText(gate('G', null, 70.5))).toBe('Main \u2265 70.5%');
  });
  it('is null when there is no mutation condition or no gate', () => {
    expect(gateScoreText(gate('G', null, null))).toBeNull();
    expect(gateScoreText(null)).toBeNull();
  });
});

describe('overallOf: whole-project values as ratios of sums', () => {
  it('weights big projects more and ignores unknown projects', () => {
    const o = overallOf([mainMeasures(1000, 100), mainMeasures(100, 100), null]);
    expect(o.coverage).toBeCloseTo(81.8, 1);
    expect(o.score).toBeNull();
    expect(o.reach).toBeNull();
  });
  it('mutation score and reach come from killed / total and mutation lines / ncloc', () => {
    const o = overallOf([mainMeasures(10, 0, { killed: 8, total: 10, lines: 50, ncloc: 1000 })]);
    expect(o).toEqual({ coverage: 100, score: 80, reach: 5 });
  });
  it('is all null with nothing known', () => {
    expect(overallOf([null])).toEqual({ coverage: null, score: null, reach: null });
  });
});
