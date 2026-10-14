import { t } from '../../i18n/index.js';
import {
  REVIEW_STATUS_ORDER,
  type ReviewItemProduct,
  type ReviewsResponseProduct,
} from '../../presentation/reviews.js';
import { fetchReviews } from '../api/client.js';
import { getState, resolveBrandDisplayName } from '../state/app-state.js';

/**
 * "Revisiones": decisions with their 90-day review date and status.
 * All values come from stored records, so they are written with textContent only.
 */

let boundMain: HTMLElement | null = null;
let loadedFor: string | undefined;
let requestId = 0;

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);

  if (className !== undefined) {
    node.className = className;
  }

  if (text !== undefined) {
    node.textContent = text;
  }

  return node;
}

function decisionText(item: ReviewItemProduct): string {
  const requested = item.requestedPercent ?? '?';

  if (item.outcome === 'approved') {
    return t('reviews.decisionApproved', {
      date: item.decidedAt,
      percent: item.approvedPercent ?? requested,
      requested,
    });
  }

  if (item.outcome === 'rejected') {
    return t('reviews.decisionRejected', { date: item.decidedAt, requested });
  }

  return t('reviews.decisionOther', { date: item.decidedAt });
}

function reviewCell(item: ReviewItemProduct): HTMLTableCellElement {
  const cell = element('td');

  if (item.reviewDate === undefined || item.daysUntilReview === undefined) {
    cell.textContent = t('reviews.invalidDate', { date: item.decidedAt });
    return cell;
  }

  const days = item.daysUntilReview;
  const relative =
    days === 0
      ? t('reviews.today')
      : days > 0
        ? t('reviews.inDays', { days })
        : t('reviews.daysAgo', { days: -days });

  cell.append(
    element('span', 'reviews-table__date', item.reviewDate),
    element('span', 'reviews-table__relative', relative),
  );

  return cell;
}

function resultCell(item: ReviewItemProduct): HTMLTableCellElement {
  const cell = element('td');

  if (item.results.length === 0) {
    cell.append(element('span', 'reviews-table__muted', t('reviews.noResult')));
    return cell;
  }

  const list = element('ul', 'reviews-table__results');

  for (const result of item.results) {
    const entry = element('li', undefined, result.label);
    entry.append(element('code', 'reviews-table__id', result.id));
    list.append(entry);
  }

  cell.append(list);
  return cell;
}

function renderRow(item: ReviewItemProduct): HTMLTableRowElement {
  const row = element('tr', `reviews-table__row reviews-table__row--${item.status}`);
  row.dataset.status = item.status;

  const statusCell = element('td');
  statusCell.append(
    element(
      'span',
      `review-status review-status--${item.status}`,
      t(`reviews.status.${item.status}`),
    ),
  );

  const clientCell = element('td', undefined, item.clientLegalName);

  const decisionCell = element('td');
  decisionCell.append(
    element('span', undefined, decisionText(item)),
    element('code', 'reviews-table__id', item.decisionId),
  );

  row.append(statusCell, clientCell, decisionCell, reviewCell(item), resultCell(item));
  return row;
}

function renderSummary(data: ReviewsResponseProduct): HTMLElement {
  const summary = element('div', 'reviews-summary');

  for (const status of REVIEW_STATUS_ORDER) {
    const count = data.counts[status];

    if (count === 0 && status === 'invalid_date') {
      continue;
    }

    const chip = element('span', `review-status review-status--${status}`);
    chip.textContent = `${t(`reviews.status.${status}`)}: ${count}`;
    summary.append(chip);
  }

  return summary;
}

function paint(content: HTMLElement, data: ReviewsResponseProduct): void {
  content.setAttribute('aria-busy', 'false');

  if (data.items.length === 0) {
    content.replaceChildren(
      element('h2', 'card__title', t('reviews.emptyTitle')),
      element('p', 'card__body', t('reviews.emptyBody')),
    );
    return;
  }

  const table = element('table', 'reviews-table');
  const head = element('thead');
  const headRow = element('tr');

  for (const key of [
    'columnStatus',
    'columnClient',
    'columnDecision',
    'columnReview',
    'columnResult',
  ]) {
    headRow.append(element('th', undefined, t(`reviews.${key}`)));
  }

  head.append(headRow);

  const body = element('tbody');
  body.append(...data.items.map(renderRow));
  table.append(head, body);

  const scroller = element('div', 'reviews-table__scroller');
  scroller.append(table);

  content.replaceChildren(
    renderSummary(data),
    scroller,
    element('p', 'form-field__hint', t('reviews.asOf', { date: data.today })),
    element('p', 'form-field__hint', t('reviews.conventionNote')),
  );
}

async function load(main: HTMLElement): Promise<void> {
  const workspace = getState().activeWorkspace;
  const content = main.querySelector<HTMLElement>('#reviews-content');
  const current = ++requestId;

  if (content === null) {
    return;
  }

  loadedFor = workspace;
  content.setAttribute('aria-busy', 'true');
  content.replaceChildren(element('p', 'card__body', t('reviews.loading')));

  try {
    const data = await fetchReviews(workspace);

    if (current === requestId) {
      paint(content, data);
    }
  } catch {
    if (current === requestId) {
      content.setAttribute('aria-busy', 'false');
      content.replaceChildren(element('p', 'card__body', t('reviews.loadError')));
    }
  }
}

export function renderReviews(main: HTMLElement): void {
  boundMain = main;
  main.innerHTML = `
    <section class="page reviews-page">
      <header class="page__header">
        <h1 class="page__title">${t('reviews.title')}</h1>
        <p class="page__subtitle">${t('reviews.subtitle')}</p>
        <p class="page__subtitle" id="reviews-brand"></p>
      </header>
      <article class="card" id="reviews-content" aria-live="polite" aria-busy="true"></article>
    </section>
  `;

  const brand = main.querySelector('#reviews-brand');

  if (brand !== null) {
    brand.textContent = t('workspace.workingWith', {
      name: resolveBrandDisplayName(getState().activeWorkspace),
    });
  }

  void load(main);
}

export function refreshReviewsView(): void {
  if (boundMain !== null && loadedFor !== getState().activeWorkspace) {
    renderReviews(boundMain);
  }
}
