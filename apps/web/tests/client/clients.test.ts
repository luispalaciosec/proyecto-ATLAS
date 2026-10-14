/**
 * @vitest-environment jsdom
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { openClientByLegalName, renderClients } from '../../src/client/pages/clients.js';
import { renderReviews } from '../../src/client/pages/reviews.js';
import {
  getState,
  normalizeRoute,
  setActiveWorkspace,
  setRoute,
} from '../../src/client/state/app-state.js';
import type {
  ClientDetailProduct,
  ClientsResponseProduct,
} from '../../src/presentation/clients.js';
import type { ReviewsResponseProduct } from '../../src/presentation/reviews.js';

const fetchClients = vi.fn();
const fetchClientDetail = vi.fn();
const fetchReviews = vi.fn();

vi.mock('../../src/client/api/client.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/client/api/client.js')>();
  return {
    ...actual,
    fetchClients: (...args: unknown[]) => fetchClients(...args),
    fetchClientDetail: (...args: unknown[]) => fetchClientDetail(...args),
    fetchReviews: (...args: unknown[]) => fetchReviews(...args),
  };
});

async function flushUi(): Promise<void> {
  for (let index = 0; index < 4; index += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

const LIST: ClientsResponseProduct = {
  workspace: 'demo-torres',
  clients: [
    {
      id: 'client.agroexport-costa-demo',
      legalName: 'Agroexport Costa Demo S.A.',
      decisions: 2,
      pendingReviews: 1,
      lastDecisionAt: '2026-09-10',
    },
    {
      id: 'client.importadora-andina-demo',
      legalName: '<i>Importadora</i> Andina Demo S.A.',
      segment: 'VIP',
      renewalActive: true,
      decisions: 2,
      pendingReviews: 0,
      lastDecisionAt: '2026-07-02',
    },
  ],
};

const ANDINA: ClientDetailProduct = {
  workspace: 'demo-torres',
  today: '2026-10-13',
  client: LIST.clients[1]!,
  policies: [
    {
      id: 'policy.discount.flete-pesado',
      policyCode: 'TARIFA-CARGA-STD',
      autonomousMaxPercent: 5,
      approverRoles: ['Gerente Comercial'],
    },
  ],
  decisions: [
    {
      decisionId: 'record.decision.andina-2026-07',
      clientLegalName: 'Importadora Andina Demo S.A.',
      outcome: 'approved',
      requestedPercent: 12,
      approvedPercent: 7,
      decidedAt: '2026-07-02',
      reviewDate: '2026-09-30',
      daysUntilReview: -13,
      status: 'with_result',
      results: [],
      notes: 'Segunda excepción ficticia.',
      evidence: [
        { id: 'record.evidence.politica-tarifas-v3', content: 'Política v3', isResult: false },
        {
          id: 'record.evidence.resultado-andina-2026-07',
          content: 'Margen 5,8%',
          recordedBy: 'Gerencia Comercial',
          isResult: true,
        },
      ],
    },
  ],
};

describe('renderClients', () => {
  beforeEach(() => {
    document.body.innerHTML = '<main id="main"></main>';
    setActiveWorkspace('demo-torres', { resetChat: true });
    fetchClients.mockReset();
    fetchClientDetail.mockReset();
    fetchReviews.mockReset();
  });

  it('routes /clientes to the clients page', () => {
    expect(normalizeRoute('/clientes')).toBe('/clientes');
  });

  it('lists clients and opens a client page with policy, timeline and evidence', async () => {
    fetchClients.mockResolvedValue(LIST);
    fetchClientDetail.mockResolvedValue(ANDINA);
    const main = document.querySelector('#main') as HTMLElement;

    renderClients(main);
    await flushUi();

    const buttons = [...main.querySelectorAll<HTMLButtonElement>('.clients-list__button')];
    expect(buttons.map((button) => button.dataset.clientId)).toEqual([
      'client.agroexport-costa-demo',
      'client.importadora-andina-demo',
    ]);
    expect(buttons[0]?.classList.contains('clients-list__button--pending')).toBe(true);
    expect(buttons[0]?.textContent).toContain('1 revisión pendiente');
    expect(buttons[0]?.textContent).toContain('2 decisiones');
    expect(main.querySelector('#clients-detail')?.hasAttribute('hidden')).toBe(true);

    buttons[1]!.click();
    await flushUi();

    expect(fetchClientDetail).toHaveBeenCalledWith('demo-torres', 'client.importadora-andina-demo');
    const detail = main.querySelector('#clients-detail') as HTMLElement;
    expect(detail.hidden).toBe(false);
    expect(detail.textContent).toContain('TARIFA-CARGA-STD: límite autónomo 5%');
    expect(detail.textContent).toContain('Aprueba: Gerente Comercial');
    expect(detail.textContent).toContain('2026-07-02 · aprobada 7% (pedía 12%)');
    expect(detail.textContent).toContain('Notas: Segunda excepción ficticia.');
    expect(detail.querySelectorAll('.client-evidence--result')).toHaveLength(1);
    expect(detail.textContent).toContain('registrada por Gerencia Comercial');
    expect(buttons[1]?.getAttribute('aria-pressed')).toBe('true');
    // Stored names are text, never HTML.
    expect(main.querySelector('i')).toBeNull();
    expect(detail.textContent).toContain('<i>Importadora</i> Andina Demo S.A.');
  });

  it('opens the client page from a client name in Revisiones', async () => {
    const reviews: ReviewsResponseProduct = {
      workspace: 'demo-torres',
      today: '2026-10-13',
      counts: { overdue: 0, due_soon: 0, on_track: 0, invalid_date: 0, with_result: 1 },
      items: [{ ...ANDINA.decisions[0]!, clientLegalName: '<i>Importadora</i> Andina Demo S.A.' }],
    };
    fetchReviews.mockResolvedValue(reviews);
    fetchClients.mockResolvedValue(LIST);
    fetchClientDetail.mockResolvedValue(ANDINA);
    setRoute('/revisiones');
    const main = document.querySelector('#main') as HTMLElement;

    renderReviews(main);
    await flushUi();
    (main.querySelector('tbody .link-button') as HTMLButtonElement).click();

    expect(getState().route).toBe('/clientes');

    renderClients(main);
    await flushUi();

    expect(fetchClientDetail).toHaveBeenCalledWith('demo-torres', 'client.importadora-andina-demo');
  });

  it('opens directly by legal name and shows load errors', async () => {
    fetchClients.mockResolvedValue(LIST);
    fetchClientDetail.mockRejectedValue(new Error('boom'));
    const main = document.querySelector('#main') as HTMLElement;

    openClientByLegalName('Agroexport Costa Demo S.A.');
    renderClients(main);
    await flushUi();

    expect(fetchClientDetail).toHaveBeenCalledWith('demo-torres', 'client.agroexport-costa-demo');
    expect(main.querySelector('#clients-detail')?.textContent).toContain(
      'No pudimos cargar la ficha de este cliente.',
    );
  });
});
