/**
 * @vitest-environment jsdom
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { renderReviews } from '../../src/client/pages/reviews.js';
import { normalizeRoute, setActiveWorkspace } from '../../src/client/state/app-state.js';
import type { ReviewsResponseProduct } from '../../src/presentation/reviews.js';

const fetchReviews = vi.fn();
const recordReviewResult = vi.fn();

vi.mock('../../src/client/api/client.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/client/api/client.js')>();
  return {
    ...actual,
    fetchReviews: (...args: unknown[]) => fetchReviews(...args),
    recordReviewResult: (...args: unknown[]) => recordReviewResult(...args),
  };
});

async function flushUi(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
}

const DATA: ReviewsResponseProduct = {
  workspace: 'demo-torres',
  today: '2026-10-13',
  counts: { overdue: 1, due_soon: 1, on_track: 0, invalid_date: 0, with_result: 1 },
  items: [
    {
      decisionId: 'record.decision.agroexport-2026-06',
      clientLegalName: '<b>Agroexport</b> Costa Demo S.A.',
      outcome: 'rejected',
      requestedPercent: 9,
      decidedAt: '2026-06-15',
      reviewDate: '2026-09-13',
      daysUntilReview: -30,
      status: 'overdue',
      results: [],
    },
    {
      decisionId: 'record.decision.pacifico-2026-07',
      clientLegalName: 'Comercial del Pacifico Demo S.A.',
      outcome: 'approved',
      requestedPercent: 8,
      approvedPercent: 6,
      decidedAt: '2026-07-25',
      reviewDate: '2026-10-23',
      daysUntilReview: 10,
      status: 'due_soon',
      results: [],
    },
    {
      decisionId: 'record.decision.andina-2026-03',
      clientLegalName: 'Importadora Andina Demo S.A.',
      outcome: 'approved',
      requestedPercent: 8,
      approvedPercent: 6,
      decidedAt: '2026-03-12',
      reviewDate: '2026-06-10',
      daysUntilReview: -125,
      status: 'with_result',
      results: [{ id: 'record.evidence.resultado-andina-2026-03', label: 'Resultado a 90 días' }],
    },
  ],
};

describe('renderReviews', () => {
  beforeEach(() => {
    document.body.innerHTML = '<main id="main"></main>';
    setActiveWorkspace('demo-torres', { resetChat: true });
    fetchReviews.mockReset();
  });

  it('routes /revisiones to the reviews page', () => {
    expect(normalizeRoute('/revisiones')).toBe('/revisiones');
  });

  it('lists decisions with status, review date, relative days and result', async () => {
    fetchReviews.mockResolvedValue(DATA);
    const main = document.querySelector('#main') as HTMLElement;

    renderReviews(main);
    await flushUi();

    expect(fetchReviews).toHaveBeenCalledWith('demo-torres');
    const rows = [...main.querySelectorAll('tbody tr')];
    expect(rows.map((row) => (row as HTMLElement).dataset.status)).toEqual([
      'overdue',
      'due_soon',
      'with_result',
    ]);
    expect(rows[0]?.textContent).toContain('Vencida');
    expect(rows[0]?.textContent).toContain('hace 30 días');
    expect(rows[0]?.textContent).toContain('Sin resultado registrado');
    expect(rows[0]?.textContent).toContain('2026-06-15 · rechazada (pedía 9%)');
    expect(rows[1]?.textContent).toContain('Próxima (≤14 días)');
    expect(rows[1]?.textContent).toContain('en 10 días');
    expect(rows[2]?.textContent).toContain('record.evidence.resultado-andina-2026-03');
    expect(main.textContent).toContain('Vencida: 1');
    expect(main.textContent).toContain('Estado calculado a 2026-10-13.');
    expect(main.textContent).toContain('resultado-90-dias');
  });

  it('writes stored values as text, never as HTML', async () => {
    fetchReviews.mockResolvedValue(DATA);
    const main = document.querySelector('#main') as HTMLElement;

    renderReviews(main);
    await flushUi();

    expect(main.querySelector('tbody b')).toBeNull();
    expect(main.textContent).toContain('<b>Agroexport</b> Costa Demo S.A.');
  });

  it('shows the empty state and the load error', async () => {
    const main = document.querySelector('#main') as HTMLElement;

    fetchReviews.mockResolvedValue({ ...DATA, items: [], counts: { ...DATA.counts, overdue: 0 } });
    renderReviews(main);
    await flushUi();
    expect(main.textContent).toContain('Todavía no hay decisiones registradas');

    fetchReviews.mockRejectedValue(new Error('boom'));
    renderReviews(main);
    await flushUi();
    expect(main.textContent).toContain('No pudimos cargar las revisiones.');
  });
});

describe('recording a result from Revisiones', () => {
  beforeEach(() => {
    document.body.innerHTML = '<main id="main"></main>';
    setActiveWorkspace('demo-torres', { resetChat: true });
    fetchReviews.mockReset();
    recordReviewResult.mockReset();
  });

  it('opens an inline form, saves and repaints with the new status', async () => {
    fetchReviews.mockResolvedValue(DATA);
    recordReviewResult.mockResolvedValue({
      evidenceId: 'record.evidence.resultado-agroexport-2026-06',
      reviews: {
        ...DATA,
        counts: { ...DATA.counts, overdue: 0, with_result: 2 },
        items: DATA.items.map((item) =>
          item.decisionId === 'record.decision.agroexport-2026-06'
            ? {
                ...item,
                status: 'with_result' as const,
                results: [
                  { id: 'record.evidence.resultado-agroexport-2026-06', label: 'Aceptó la tarifa' },
                ],
              }
            : item,
        ),
      },
    });
    const main = document.querySelector('#main') as HTMLElement;

    renderReviews(main);
    await flushUi();

    const firstRow = main.querySelector('tbody tr') as HTMLElement;
    (firstRow.querySelector('.review-result-open') as HTMLButtonElement).click();

    const textarea = firstRow.querySelector('textarea') as HTMLTextAreaElement;
    const recordedBy = firstRow.querySelector('input') as HTMLInputElement;
    textarea.value = 'Aceptó la tarifa';
    recordedBy.value = 'Gerencia Comercial';
    (firstRow.querySelector('form') as HTMLFormElement).dispatchEvent(
      new Event('submit', { cancelable: true }),
    );
    await flushUi();

    expect(recordReviewResult).toHaveBeenCalledWith(
      'demo-torres',
      'record.decision.agroexport-2026-06',
      'Aceptó la tarifa',
      'Gerencia Comercial',
    );
    expect(main.querySelector('#reviews-message')?.textContent).toBe(
      'Resultado registrado para <b>Agroexport</b> Costa Demo S.A..',
    );
    expect(main.textContent).toContain('Vencida: 0');
    expect(main.textContent).toContain('Aceptó la tarifa');
  });

  it('cancels without saving and shows server errors', async () => {
    fetchReviews.mockResolvedValue(DATA);
    recordReviewResult.mockRejectedValue(new Error('Escribe el resultado observado.'));
    const main = document.querySelector('#main') as HTMLElement;

    renderReviews(main);
    await flushUi();

    let row = main.querySelector('tbody tr') as HTMLElement;
    (row.querySelector('.review-result-open') as HTMLButtonElement).click();
    (row.querySelector('.btn--ghost') as HTMLButtonElement).click();
    expect(row.querySelector('form')).toBeNull();
    expect(row.textContent).toContain('Sin resultado registrado');

    row = main.querySelector('tbody tr') as HTMLElement;
    (row.querySelector('.review-result-open') as HTMLButtonElement).click();
    (row.querySelector('form') as HTMLFormElement).dispatchEvent(
      new Event('submit', { cancelable: true }),
    );
    await flushUi();

    expect(main.querySelector('#reviews-message')?.textContent).toBe(
      'Escribe el resultado observado.',
    );
    // Cancel never called the API; only the later submit did.
    expect(recordReviewResult).toHaveBeenCalledTimes(1);
  });
});

describe('CSV export link', () => {
  it('points to the export of the active brand', async () => {
    document.body.innerHTML = '<main id="main"></main>';
    setActiveWorkspace('demo-torres', { resetChat: true });
    fetchReviews.mockResolvedValue(DATA);
    const main = document.querySelector('#main') as HTMLElement;

    renderReviews(main);
    await flushUi();

    const link = main.querySelector('#reviews-export') as HTMLAnchorElement;
    expect(link.textContent).toBe('Exportar CSV');
    expect(link.getAttribute('href')).toBe('/api/decisions/export?workspace=demo-torres');
    expect(link.hasAttribute('download')).toBe(true);
  });
});
