import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderPrList } from '../src/ui/prList';
import { hideCollidingLabels } from '../src/ui/widgets';
import { FakeData, NOW, gate, makePr, noData, project } from './fixtures';

let root: HTMLElement;
const keys = () => [...root.querySelectorAll('tbody tr[data-pr]')].map((r) => r.getAttribute('data-pr'));
const cell = (k: string, c: string) => root.querySelector(`tr[data-pr="${k}"] [data-col="${c}"]`)?.textContent ?? '';
const tile = (n: string) => root.querySelector(`[data-tile="${n}"] .v`)?.textContent ?? '';

beforeEach(() => {
  document.body.innerHTML = '<div id="r"></div>';
  root = document.getElementById('r')!;
});

const data = () => new FakeData([project('p', [
  makePr('14', { score: 70.9, scoreBefore: 55, durationSec: 1320, hours: 3, measures: { new_mutation_survived: 19, new_mutation_no_coverage: 12 } }),
  makePr('13', { score: 84, scoreBefore: 60, durationSec: 600, hours: 30, measures: { new_mutation_survived: 3, new_mutation_no_coverage: 1 } }),
  noData('12', 60),
  makePr('10', { score: 80, hours: 24 * 9 }),
  makePr('1', { score: 50, hours: 24 * 40 }),
], null, { gate: gate('Mutation gate', 80, 70) })]);

describe('PR list', () => {
  it('lists PRs of the last 30 days, newest first, and the tiles', async () => {
    await renderPrList(root, data(), { key: 'p', name: 'p' }, () => {}, () => NOW);
    expect(keys()).toEqual(['14', '13', '12', '10']);
    expect(tile('failingOpen')).toBe('1');
    expect(root.querySelector('.md-sub')?.textContent).toContain('3 of 4 PRs have mutation data');
    expect(tile('passRate')).toBe('67%');
  });

  it('the four tiles: before to after, failing now, pass rate, time; no median or trend', async () => {
    await renderPrList(root, data(), { key: 'p', name: 'p' }, () => {}, () => NOW);
    expect([...root.querySelectorAll('[data-tile]')].map((t) => t.getAttribute('data-tile'))).toEqual(['improvement', 'failingOpen', 'passRate', 'duration']);
    expect(tile('improvement')).toMatch(/^\d+%→\d+%$/);
    expect(tile('duration')).toBe('32m');
    expect(root.textContent?.toLowerCase()).not.toContain('median');
  });

  const withTeams = () => {
    const d = data();
    d.portfolios = [{ key: 'r', name: 'Routing', projectKeys: ['p', 'q'] }, { key: 'x', name: 'Other', projectKeys: ['q'] }, { key: 'y', name: 'Platform', projectKeys: ['p'] }];
    return d;
  };

  it('the subtitle names the Sonar Portfolios the component is in, and none when it is in none', async () => {
    await renderPrList(root, withTeams(), { key: 'p', name: 'p' }, () => {}, () => NOW);
    expect(root.querySelector('.md-sub')?.textContent).toContain('Portfolio: Routing, Platform');
    await renderPrList(root, data(), { key: 'p', name: 'p' }, () => {}, () => NOW);
    expect(root.querySelector('.md-sub')?.textContent).not.toContain('Portfolio');
  });

  it('the component row sits on top: same numbers as its overview row, portfolios, and a link back', async () => {
    await renderPrList(root, withTeams(), { key: 'p', name: 'p' }, () => {}, () => NOW);
    const cells = [...root.querySelectorAll('tr[data-row="component"] td')].map((c) => c.textContent);
    expect(cells).toEqual(['p', 'Routing, Platform', '55.0%', '70.9%', '▲ +15.9', 'Gated', 'New code \u2265 80%, Main \u2265 70%', 'Fail', 'Needs Work', '2026-10-05', '22m']);
    const order = [...root.querySelectorAll('[data-card]')].map((c) => c.getAttribute('data-card'));
    expect(order.slice(0, 3)).toEqual(['component', 'line', 'details']);
    expect(root.querySelector('a[data-action="back"]')?.getAttribute('href')).toContain('/extension/mutationreport/overview');
  });

  it('cards: recent PR before/after bars and the mutant distribution', async () => {
    await renderPrList(root, data(), { key: 'p', name: 'p' }, () => {}, () => NOW);
    expect([...root.querySelectorAll('[data-card="scores"] [data-bar]')].map((b) => b.getAttribute('data-bar'))).toEqual(['14', '13', '10']);
    expect(root.querySelector('[data-card="scores"] [data-bar="14"] .p')?.textContent).toBe('55% → 71%');
    expect(root.querySelector('[data-card="scores"] [data-bar="10"] .p')?.textContent).toBe('- → 80%');
    expect(root.querySelector('[data-card="distribution"] [data-part="alive"]')?.textContent).toBe('41');
  });

  describe('score over time', () => {
    const line = () => root.querySelector('[data-card="line"]')!;
    const dots = () => [...line().querySelectorAll('circle[data-point]')].map((c) => c.getAttribute('data-point'));
    const HISTORY = [
      { date: '2026-09-20T08:00:00Z', score: 77.8 }, { date: '2026-09-25T08:00:00Z', score: 77.8 },
      { date: '2026-10-01T08:00:00Z', score: 88.1 }, { date: '2026-10-04T08:00:00Z', score: 88.1 },
    ];
    const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
    /** The page with the score card filled: the history arrives after the first paint. */
    const render = async (d: FakeData, branch?: string) => {
      await renderPrList(root, d, { key: 'p', name: 'p' }, () => {}, () => NOW, branch);
      await flush();
    };

    it('draws the main branch score with a dot where it changed, and says the score now and the previous score', async () => {
      const d = data();
      d.history[''] = HISTORY;
      await render(d);
      expect(d.calls).toContain('loadScoreHistory:p:');
      expect(line().querySelector('h2')?.textContent).toBe('Mutation score over time: main branch');
      // "before" is not used here: on these pages it means new_mutation_score_before of a pull request
      expect(line().querySelector('[data-line="now"]')?.textContent).toBe('88.1% since 2026-10-01 (previous score: 77.8%)');
      expect(dots()).toEqual(['2026-09-20', '2026-10-01']);
      expect(line().querySelector('polyline')?.getAttribute('points')?.split(' ')).toHaveLength(4);
      expect([...line().querySelectorAll('text.val')].map((t) => t.textContent)).toEqual(['77.8%', '88.1%']);
    });

    it('a pull request score is not on the line: only the analyses of the branch are', async () => {
      const d = data();
      d.history[''] = HISTORY;
      await render(d);
      expect(cell('14', 'score')).toContain('70.9%');
      expect(line().textContent).not.toContain('70.9%');
    });

    it('reads the branch the page is opened on', async () => {
      const d = data();
      d.history['release-1'] = [{ date: '2026-10-02T08:00:00Z', score: 61 }];
      await render(d, 'release-1');
      expect(d.calls).toContain('loadScoreHistory:p:release-1');
      expect(line().querySelector('h2')?.textContent).toBe('Mutation score over time: branch release-1');
      expect(line().querySelector('[data-line="now"]')?.textContent).toBe('61.0% since 2026-10-02');
      expect(dots()).toEqual(['2026-10-02']);
    });

    it('a branch with no mutation score gets a message, no chart', async () => {
      await render(data());
      expect(line().textContent).toContain('no analysis with a mutation score yet');
      expect(line().querySelector('[data-line="why-empty"]')?.textContent).toContain('published with its report on this branch');
      expect(line().querySelector('svg')).toBeNull();
    });

    it('a history that cannot be read is said to be unknown, not "no score"', async () => {
      const d = data();
      d.history[''] = null;
      await render(d);
      expect(line().textContent).toContain('cannot be read');
      expect(line().textContent).not.toContain('no analysis with a mutation score yet');
      expect(line().querySelector('svg')).toBeNull();
      expect(root.querySelector('tr[data-row="component"]')).not.toBeNull();
    });

    it('says what the score covers: the files of the report, and every analysis Sonar keeps', async () => {
      await render(data());
      expect(line().querySelector('.md-note2')?.textContent).toContain('the whole repository only when the run mutated all of it');
      expect(line().querySelector('.md-note2')?.textContent).toContain('not limited to the last 30 days');
      expect(line().querySelector('.md-note2')?.textContent).toContain('Dates are UTC');
    });

    it('hides a score label that would print on top of another one, and keeps the score now', async () => {
      const d = data();
      d.history[''] = [{ date: '2026-09-10T08:00:00Z', score: 64.2 }, { date: '2026-09-11T08:00:00Z', score: 70.5 },
        { date: '2026-09-12T08:00:00Z', score: 66.1 }, { date: '2026-10-20T08:00:00Z', score: 76 }];
      await render(d);
      // jsdom has no layout: give each label the box it would have at 36 px wide, as on a 400 px chart.
      const labels = [...line().querySelectorAll<SVGElement>('text.val')];
      const left = [59, 70, 80, 461];
      labels.forEach((l, i) => { l.getBoundingClientRect = () => ({ left: left[i], width: 36, right: left[i] + 36 } as DOMRect); });
      hideCollidingLabels(line());
      expect(labels.map((l) => l.style.display)).toEqual(['', 'none', 'none', '']);
      // A wider chart: the same labels are far enough apart and all come back.
      const wide = [59, 200, 340, 900];
      labels.forEach((l, i) => { l.getBoundingClientRect = () => ({ left: wide[i], width: 36, right: wide[i] + 36 } as DOMRect); });
      hideCollidingLabels(line());
      expect(labels.map((l) => l.style.display)).toEqual(['', '', '', '']);
    });

    it('labels only the first and the last change when the score changed many times', async () => {
      const d = data();
      d.history[''] = Array.from({ length: 12 }, (_, i) => ({ date: `2026-09-${String(10 + i).padStart(2, '0')}T08:00:00Z`, score: 50 + i }));
      await render(d);
      expect(dots()).toHaveLength(12);
      expect([...line().querySelectorAll('text.val')].map((t) => t.textContent)).toEqual(['50.0%', '61.0%']);
    });

    it('the score axis is around the scores, not 0 to 100', async () => {
      const d = data();
      d.history[''] = HISTORY;
      await render(d);
      expect([...line().querySelectorAll('text.axis')].map((t) => t.textContent)).toEqual(['70%', '80%', '90%']);
    });

    it('writes the first date, the last date and dates between them under the line', async () => {
      const d = data();
      d.history[''] = HISTORY;
      await render(d);
      expect([...line().querySelectorAll('text.date')].map((t) => t.textContent))
        .toEqual(['2026-09-20', '2026-09-23', '2026-09-27', '2026-09-30', '2026-10-04']);
    });

    it('writes each date one time when the history is short', async () => {
      const d = data();
      d.history[''] = [{ date: '2026-10-02T08:00:00Z', score: 61 }, { date: '2026-10-02T15:00:00Z', score: 64 }, { date: '2026-10-03T09:00:00Z', score: 66 }];
      await render(d);
      expect([...line().querySelectorAll('text.date')].map((t) => t.textContent)).toEqual(['2026-10-02', '2026-10-03']);
      d.history[''] = [{ date: '2026-10-02T08:00:00Z', score: 61 }];
      await render(d);
      expect([...line().querySelectorAll('text.date')].map((t) => t.textContent)).toEqual(['2026-10-02']);
    });

    it('fills the width of the card: a position is a share of the width, and the text is not scaled', async () => {
      const d = data();
      d.history[''] = HISTORY;
      await render(d);
      expect(line().querySelector('svg')?.hasAttribute('viewBox')).toBe(false);
      expect([...line().querySelectorAll('circle[data-point]')].map((c) => c.getAttribute('cx'))).toEqual(['0.00%', '78.57%']);
      expect(line().querySelector('polyline')?.getAttribute('points')?.split(' ')[3]).toMatch(/^100\.00,/);
    });

    it('the pull request list is painted before the history arrives: the card says loading, then gets the line', async () => {
      const d = data();
      let arrive: (points: typeof HISTORY) => void = () => {};
      d.loadScoreHistory = () => new Promise((resolve) => { arrive = resolve; });
      await renderPrList(root, d, { key: 'p', name: 'p' }, () => {}, () => NOW);
      expect(keys()).toEqual(['14', '13', '12', '10']);
      expect(line().querySelector('[data-line="loading"]')?.textContent).toBe('Loading the score history...');
      expect(line().querySelector('svg')).toBeNull();
      arrive(HISTORY);
      await flush();
      expect(line().querySelector('[data-line="loading"]')).toBeNull();
      expect(line().querySelector('[data-line="now"]')?.textContent).toContain('88.1% since 2026-10-01');
      expect([...root.querySelectorAll('[data-card]')].map((c) => c.getAttribute('data-card')).slice(0, 3)).toEqual(['component', 'line', 'details']);
    });

    it('a history read that fails does not break the page: the card says it cannot be read', async () => {
      const d = data();
      d.loadScoreHistory = () => Promise.reject(new Error('boom'));
      await render(d);
      expect(keys()).toEqual(['14', '13', '12', '10']);
      expect(line().textContent).toContain('cannot be read');
    });
  });

  it('changing a filter keeps the chosen option and repaints only the table', async () => {
    await renderPrList(root, data(), { key: 'p', name: 'p' }, () => {}, () => NOW);
    const select = root.querySelector<HTMLSelectElement>('select[data-filter="status"]')!;
    select.value = 'failing';
    select.dispatchEvent(new Event('change'));
    expect(keys()).toEqual(['14']);
    expect(root.querySelector<HTMLSelectElement>('select[data-filter="status"]')).toBe(select);
    expect(select.value).toBe('failing');
  });

  it('shows scan date, before, after, change, gate, time and counts; dashes for a PR without data', async () => {
    await renderPrList(root, data(), { key: 'p', name: 'p' }, () => {}, () => NOW);
    expect(cell('14', 'scan')).toBe('2026-10-05');
    expect(cell('14', 'before')).toBe('55.0%');
    expect(cell('14', 'score')).toContain('70.9%');
    expect(cell('14', 'change')).toBe('▲ +15.9');
    expect(cell('14', 'gate')).toBe('Fail');
    expect(cell('14', 'time')).toBe('22m');
    expect(cell('14', 'survived')).toBe('19');
    expect(cell('13', 'gate')).toBe('Pass');
    expect(cell('12', 'gate')).toBe('No data');
    expect(cell('12', 'before')).toBe('-');
    expect(cell('12', 'score')).toBe('-');
    expect(cell('12', 'time')).toBe('-');
    expect(cell('12', 'survived')).toBe('-');
  });

  it('a score equal to the gate minimum passes; no first score leaves the change empty', async () => {
    await renderPrList(root, data(), { key: 'p', name: 'p' }, () => {}, () => NOW);
    expect(cell('10', 'gate')).toBe('Pass');
    expect(cell('10', 'change')).toBe('-');
  });

  it('status filter', async () => {
    await renderPrList(root, data(), { key: 'p', name: 'p' }, () => {}, () => NOW);
    const sel = root.querySelector<HTMLSelectElement>('select[data-filter="status"]')!;
    sel.value = 'failing';
    sel.dispatchEvent(new Event('change'));
    expect(keys()).toEqual(['14']);
    sel.value = 'nodata';
    sel.dispatchEvent(new Event('change'));
    expect(keys()).toEqual(['12']);
  });

  it('date filter', async () => {
    await renderPrList(root, data(), { key: 'p', name: 'p' }, () => {}, () => NOW);
    const sel = root.querySelector<HTMLSelectElement>('select[data-filter="days"]')!;
    sel.value = '7';
    sel.dispatchEvent(new Event('change'));
    expect(keys()).toEqual(['14', '13', '12']);
  });

  it('clicking a PR calls onOpen with its result', async () => {
    const onOpen = vi.fn();
    await renderPrList(root, data(), { key: 'p', name: 'p' }, onOpen, () => NOW);
    root.querySelector<HTMLButtonElement>('tr[data-pr="13"] [data-action="open"]')!.click();
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ pr: expect.objectContaining({ key: '13' }) }));
  });

  it('zero PRs: message, no crash', async () => {
    await renderPrList(root, new FakeData([project('p', [])]), { key: 'p', name: 'p' }, () => {}, () => NOW);
    expect(root.textContent).toContain('No pull requests in the last 30 days');
  });

  it('load error: message with the cause', async () => {
    await renderPrList(root, new FakeData([project('p', [], 'HTTP 403 /api/x')]), { key: 'p', name: 'p' }, () => {}, () => NOW);
    expect(root.textContent).toContain('HTTP 403');
  });

  it('a PR with data but no score has no gate result and stays out of the pass rate', async () => {
    const d = new FakeData([project('p', [makePr('1', { score: 90 }), makePr('2', { score: null })])]);
    await renderPrList(root, d, { key: 'p', name: 'p' }, () => {}, () => NOW);
    expect(cell('2', 'gate')).toBe('-');
    expect(tile('passRate')).toBe('100%');
  });

  it('the component card shows the real gate: Gated, Gate score, Gate result of the last PR (not the agent threshold)', async () => {
    await renderPrList(root, data(), { key: 'p', name: 'p' }, () => {}, () => NOW);
    const row = (c: string) => root.querySelector(`tr[data-row="component"] [data-col="${c}"]`)?.textContent ?? '';
    expect(row('gated')).toBe('Gated');
    expect(row('gate-score')).toBe('New code \u2265 80%, Main \u2265 70%');
    expect(row('gate-result')).toBe('Fail');
    expect(root.textContent).not.toContain('Mutation gate');
  });

  it('a gate that cannot be read shows "-", and a gate with no mutation condition shows Not gated', async () => {
    const unreadable = new FakeData([project('p', [makePr('1', { score: 90 })], null, { gate: null })]);
    await renderPrList(root, unreadable, { key: 'p', name: 'p' }, () => {}, () => NOW);
    expect(cell('1', 'gate')).toBe('-');
    const notGated = new FakeData([project('p', [makePr('1', { score: 90 })], null, { gate: gate('Sonar way', null) })]);
    await renderPrList(root, notGated, { key: 'p', name: 'p' }, () => {}, () => NOW);
    expect(cell('1', 'gate')).toBe('-');
  });

  it('says what open means', async () => {
    await renderPrList(root, data(), { key: 'p', name: 'p' }, () => {}, () => NOW);
    expect(root.textContent).toContain('analyzed in the last 7 days');
  });

  it('explains before, after and time taken', async () => {
    await renderPrList(root, data(), { key: 'p', name: 'p' }, () => {}, () => NOW);
    expect(root.textContent).toContain('Before = new-code score of the first run');
    expect(root.textContent).toContain('Time taken = the whole agent run');
  });

  it('a server without pull request analysis gets a clear message', async () => {
    await renderPrList(root, new FakeData([project('p', [], 'HTTP 404 /api/project_pull_requests/list')]), { key: 'p', name: 'p' }, () => {}, () => NOW);
    expect(root.textContent).toContain('no pull request analysis');
  });

  it('a threshold that was assumed is flagged', async () => {
    const d = new FakeData([project('p', [makePr('1', { thresholdAssumed: true })])]);
    await renderPrList(root, d, { key: 'p', name: 'p' }, () => {}, () => NOW);
    expect(root.textContent).toContain('threshold assumed');
  });
});
