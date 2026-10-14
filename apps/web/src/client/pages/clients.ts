import { t } from '../../i18n/index.js';
import type {
  ClientDecisionProduct,
  ClientDetailProduct,
  ClientSummaryProduct,
  ClientsResponseProduct,
} from '../../presentation/clients.js';
import { fetchClientDetail, fetchClients } from '../api/client.js';
import { getState, resolveBrandDisplayName, setRoute } from '../state/app-state.js';

/**
 * "Clientes": list of clients and, for the selected one, its policy and decision timeline with
 * cited evidence and 90-day results. Stored values are written with textContent only.
 */

let boundMain: HTMLElement | null = null;
let loadedFor: string | undefined;
let selectedClientId: string | undefined;
/** Set by other pages (Revisiones) to open a client's page by legal name. */
let pendingLegalName: string | undefined;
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

/** Opens the Clientes page on the client with this legal name (used from Revisiones). */
export function openClientByLegalName(legalName: string): void {
  pendingLegalName = legalName;
  selectedClientId = undefined;
  loadedFor = undefined;
  setRoute('/clientes');
}

function summaryFacts(client: ClientSummaryProduct): string[] {
  const facts = [
    client.decisions === 1
      ? t('clients.decisionsCountOne')
      : t('clients.decisionsCount', { count: client.decisions }),
  ];

  if (client.pendingReviews > 0) {
    facts.push(
      client.pendingReviews === 1
        ? t('clients.pendingCountOne')
        : t('clients.pendingCount', { count: client.pendingReviews }),
    );
  }

  if (client.lastDecisionAt !== undefined) {
    facts.push(t('clients.lastDecision', { date: client.lastDecisionAt }));
  }

  return facts;
}

function renderList(container: HTMLElement, data: ClientsResponseProduct): void {
  container.setAttribute('aria-busy', 'false');

  if (data.clients.length === 0) {
    container.replaceChildren(
      element('h2', 'card__title', t('clients.emptyTitle')),
      element('p', 'card__body', t('clients.emptyBody')),
    );
    return;
  }

  const list = element('ul', 'clients-list');

  for (const client of data.clients) {
    const item = element('li', 'clients-list__item');
    const button = element('button', 'clients-list__button');
    button.type = 'button';
    button.dataset.clientId = client.id;
    button.setAttribute('aria-pressed', String(client.id === selectedClientId));
    button.append(
      element('span', 'clients-list__name', client.legalName),
      element('span', 'clients-list__facts', summaryFacts(client).join(' · ')),
    );

    if (client.pendingReviews > 0) {
      button.classList.add('clients-list__button--pending');
    }

    button.addEventListener('click', () => {
      selectedClientId = client.id;
      for (const other of list.querySelectorAll('.clients-list__button')) {
        other.setAttribute('aria-pressed', String(other === button));
      }
      void loadDetail();
    });

    item.append(button);
    list.append(item);
  }

  container.replaceChildren(list);
}

function relativeDays(days: number | undefined): string {
  if (days === undefined) {
    return '';
  }

  if (days === 0) {
    return t('reviews.today');
  }

  return days > 0 ? t('reviews.inDays', { days }) : t('reviews.daysAgo', { days: -days });
}

function decisionHeadline(decision: ClientDecisionProduct): string {
  const requested = decision.requestedPercent ?? '?';

  if (decision.outcome === 'approved') {
    return t('reviews.decisionApproved', {
      date: decision.decidedAt,
      percent: decision.approvedPercent ?? requested,
      requested,
    });
  }

  if (decision.outcome === 'rejected') {
    return t('reviews.decisionRejected', { date: decision.decidedAt, requested });
  }

  return t('reviews.decisionOther', { date: decision.decidedAt });
}

function renderDecision(decision: ClientDecisionProduct): HTMLLIElement {
  const item = element('li', `client-timeline__item client-timeline__item--${decision.status}`);
  item.dataset.decisionId = decision.decisionId;

  const header = element('div', 'client-timeline__header');
  header.append(
    element('span', 'client-timeline__headline', decisionHeadline(decision)),
    element(
      'span',
      `review-status review-status--${decision.status}`,
      t(`reviews.status.${decision.status}`),
    ),
  );
  item.append(header);

  if (decision.reviewDate !== undefined) {
    item.append(
      element(
        'p',
        'client-timeline__meta',
        t('clients.review', {
          date: decision.reviewDate,
          relative: relativeDays(decision.daysUntilReview),
        }),
      ),
    );
  }

  if (decision.notes !== undefined) {
    item.append(
      element('p', 'client-timeline__notes', t('clients.notes', { notes: decision.notes })),
    );
  }

  if (decision.evidence.length > 0) {
    const evidenceTitle = element(
      'p',
      'client-timeline__evidence-title',
      t('clients.evidenceTitle'),
    );
    const list = element('ul', 'client-timeline__evidence');

    for (const evidence of decision.evidence) {
      const entry = element('li', evidence.isResult ? 'client-evidence--result' : undefined);

      if (evidence.isResult) {
        entry.append(
          element('span', 'review-status review-status--with_result', t('clients.resultBadge')),
        );
      }

      entry.append(element('span', 'client-evidence__content', evidence.content));

      if (evidence.recordedBy !== undefined) {
        entry.append(
          element(
            'span',
            'client-evidence__by',
            t('clients.recordedBy', { name: evidence.recordedBy }),
          ),
        );
      }

      entry.append(element('code', 'reviews-table__id', evidence.id));
      list.append(entry);
    }

    item.append(evidenceTitle, list);
  }

  item.append(element('code', 'reviews-table__id', decision.decisionId));
  return item;
}

function renderDetail(container: HTMLElement, data: ClientDetailProduct): void {
  container.setAttribute('aria-busy', 'false');

  const client = data.client;
  const title = element('h2', 'card__title', client.legalName);
  const facts = [
    ...(client.segment !== undefined ? [t('clients.segment', { segment: client.segment })] : []),
    ...(client.renewalActive !== undefined
      ? [client.renewalActive ? t('clients.renewalActive') : t('clients.renewalInactive')]
      : []),
    ...summaryFacts(client),
  ];
  const meta = element('p', 'card__body', facts.join(' · '));
  const id = element('code', 'reviews-table__id', client.id);

  const policyTitle = element('h3', 'client-detail__section', t('clients.policiesTitle'));
  const policies = element('ul', 'client-detail__policies');

  if (data.policies.length === 0) {
    policies.append(element('li', 'reviews-table__muted', t('clients.noPolicy')));
  }

  for (const policy of data.policies) {
    const entry = element(
      'li',
      undefined,
      policy.autonomousMaxPercent !== undefined
        ? t('clients.policyLimit', {
            code: policy.policyCode,
            percent: policy.autonomousMaxPercent,
          })
        : policy.policyCode,
    );

    if (policy.approverRoles.length > 0) {
      entry.append(
        element(
          'span',
          'client-evidence__by',
          t('clients.approvedBy', { roles: policy.approverRoles.join(', ') }),
        ),
      );
    }

    policies.append(entry);
  }

  const timelineTitle = element('h3', 'client-detail__section', t('clients.timelineTitle'));
  const timeline = element('ol', 'client-timeline');

  if (data.decisions.length === 0) {
    timeline.append(element('li', 'reviews-table__muted', t('clients.noDecisions')));
  }

  timeline.append(...data.decisions.map(renderDecision));

  container.replaceChildren(
    title,
    meta,
    id,
    policyTitle,
    policies,
    timelineTitle,
    timeline,
    element('p', 'form-field__hint', t('reviews.asOf', { date: data.today })),
  );
}

async function loadDetail(): Promise<void> {
  const container = boundMain?.querySelector<HTMLElement>('#clients-detail');

  if (container === null || container === undefined || selectedClientId === undefined) {
    return;
  }

  const current = ++requestId;
  container.hidden = false;
  container.setAttribute('aria-busy', 'true');
  container.replaceChildren(element('p', 'card__body', t('clients.detailLoading')));

  try {
    const data = await fetchClientDetail(getState().activeWorkspace, selectedClientId);

    if (current === requestId) {
      renderDetail(container, data);
    }
  } catch {
    if (current === requestId) {
      container.setAttribute('aria-busy', 'false');
      container.replaceChildren(element('p', 'card__body', t('clients.detailError')));
    }
  }
}

async function loadList(main: HTMLElement): Promise<void> {
  const container = main.querySelector<HTMLElement>('#clients-list');

  if (container === null) {
    return;
  }

  const workspace = getState().activeWorkspace;
  loadedFor = workspace;
  container.setAttribute('aria-busy', 'true');
  container.replaceChildren(element('p', 'card__body', t('clients.loading')));

  try {
    const data = await fetchClients(workspace);

    if (pendingLegalName !== undefined) {
      selectedClientId = data.clients.find((client) => client.legalName === pendingLegalName)?.id;
      pendingLegalName = undefined;
    }

    if (!data.clients.some((client) => client.id === selectedClientId)) {
      selectedClientId = undefined;
    }

    renderList(container, data);

    if (selectedClientId !== undefined) {
      await loadDetail();
    }
  } catch {
    container.setAttribute('aria-busy', 'false');
    container.replaceChildren(element('p', 'card__body', t('clients.loadError')));
  }
}

export function renderClients(main: HTMLElement): void {
  boundMain = main;
  main.innerHTML = `
    <section class="page clients-page">
      <header class="page__header">
        <h1 class="page__title">${t('clients.title')}</h1>
        <p class="page__subtitle">${t('clients.subtitle')}</p>
        <p class="page__subtitle" id="clients-brand"></p>
      </header>
      <div class="clients-layout">
        <article class="card" id="clients-list" aria-live="polite" aria-busy="true"></article>
        <article class="card" id="clients-detail" aria-live="polite" hidden></article>
      </div>
    </section>
  `;

  const brand = main.querySelector('#clients-brand');

  if (brand !== null) {
    brand.textContent = t('workspace.workingWith', {
      name: resolveBrandDisplayName(getState().activeWorkspace),
    });
  }

  void loadList(main);
}

export function refreshClientsView(): void {
  if (boundMain !== null && loadedFor !== getState().activeWorkspace) {
    selectedClientId = undefined;
    renderClients(boundMain);
  }
}
