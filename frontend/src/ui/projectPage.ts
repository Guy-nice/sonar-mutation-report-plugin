import type { PageContext } from '../context';
import { injectStyles } from '../styles';
import type { DataSource, PrResult } from '../types';
import { h } from './dom';
import { renderPrDetail } from './prDetail';
import { renderPrList } from './prList';

export type DetailRenderer = (
  root: HTMLElement, data: DataSource, projectKey: string, pr: PrResult, onBack: () => void, now?: () => Date,
) => Promise<void> | void;

export async function renderProjectPage(
  root: HTMLElement, data: DataSource, ctx: PageContext, now: () => Date = () => new Date(), detail: DetailRenderer = renderPrDetail,
): Promise<void> {
  injectStyles();
  const project = { key: ctx.project, name: ctx.project };

  async function showList(prefix?: HTMLElement): Promise<void> {
    await renderPrList(root, data, project, (pr) => void showDetail(pr), now, ctx.kind === 'branch' ? ctx.name : undefined);
    if (prefix) root.querySelector('.md')?.prepend(prefix);
  }

  async function showDetail(pr: PrResult): Promise<void> {
    await detail(root, data, ctx.project, pr, () => void showList(), now);
  }

  if (ctx.kind === 'pr') {
    const pr = await data.loadPullRequest(ctx.project, ctx.pr);
    if (pr) {
      await showDetail(pr);
      return;
    }
    await showList(h('div', { class: 'md-note' }, `Pull request ${ctx.pr} was not found. It may have been deleted by Sonar housekeeping. Showing all pull requests.`));
    return;
  }
  if (ctx.kind === 'branch') {
    await showList(h('div', { class: 'md-note' }, `This page lists the pull requests of the project. Of the "${ctx.name}" branch it shows the score over time only.`));
    return;
  }
  await showList();
}
