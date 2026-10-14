/**
 * @vitest-environment jsdom
 */
import { describe, expect, it } from 'vitest';

import { renderChatSources } from '../../src/client/lib/chat-sources.js';
import { mapHistoryMessagesToUi } from '../../src/client/lib/history.js';
import type { ChatSourcesProduct } from '../../src/presentation/chat-sources.js';
import { mapChatResponse } from '../../src/presentation/map-chat-response.js';

const SOURCES: ChatSourcesProduct = {
  tools: [
    {
      kind: 'policy',
      id: 'policy.discount.flete-pesado',
      label: 'TARIFA-CARGA-STD',
      detail: 'límite autónomo 5%',
    },
    {
      kind: 'decision',
      id: 'record.decision.nueva',
      label: 'Cliente Ficticio S.A.',
      detail: '2026-10-01 · rechazada (pedía 9%)',
      written: true,
    },
  ],
  context: [
    {
      kind: 'document',
      id: '<img src=x onerror=alert(1)>.md#1',
      label: '<img src=x onerror=alert(1)>.md',
      detail: 'fragmento 1/2',
    },
  ],
};

describe('renderChatSources', () => {
  it('renders both groups with kind, label, detail and id, plus the context caveat', () => {
    const element = renderChatSources(SOURCES);

    expect(element.tagName).toBe('DETAILS');
    expect(element.querySelector('summary')?.textContent).toBe('Fuentes (3)');
    expect(element.textContent).toContain('Consultado por las herramientas');
    expect(element.textContent).toContain('Disponible en el contexto automático');
    expect(element.textContent).toContain('no se puede saber cuáles usó realmente');
    expect(element.textContent).toContain('TARIFA-CARGA-STD');
    expect(element.textContent).toContain('límite autónomo 5%');
    expect(element.textContent).toContain('registrado en este turno');
    expect(element.querySelectorAll('code')[0]?.textContent).toBe('policy.discount.flete-pesado');
  });

  it('shows file names as text, never as HTML', () => {
    const element = renderChatSources(SOURCES);

    expect(element.querySelector('img')).toBeNull();
    expect(element.textContent).toContain('<img src=x onerror=alert(1)>.md');
  });

  it('omits the context group when there is nothing in it', () => {
    const element = renderChatSources({ tools: SOURCES.tools, context: [] });

    expect(element.textContent).not.toContain('Disponible en el contexto automático');
    expect(element.querySelector('summary')?.textContent).toBe('Fuentes (2)');
  });
});

describe('sources in chat data', () => {
  it('carries sources from the chat response and from the stored history', () => {
    const view = mapChatResponse({
      mode: 'llm',
      llm_message: 'Hola',
      success: true,
      sources: SOURCES,
    });
    expect(view.sources).toEqual(SOURCES);

    const [user, assistant] = mapHistoryMessagesToUi([
      { id: 'h.0', role: 'user', content: 'Pregunta', createdAt: '2026-10-13T00:00:00.000Z' },
      {
        id: 'h.1',
        role: 'assistant',
        content: 'Respuesta',
        createdAt: '2026-10-13T00:00:01.000Z',
        sources: SOURCES,
      },
    ]);

    expect(user?.sources).toBeUndefined();
    expect(assistant?.sources).toEqual(SOURCES);
  });
});
