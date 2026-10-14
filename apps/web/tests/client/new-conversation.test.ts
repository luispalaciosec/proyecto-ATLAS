/**
 * @vitest-environment jsdom
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { renderChat } from '../../src/client/pages/chat.js';
import {
  getState,
  patchState,
  setActiveWorkspace,
  setRoute,
} from '../../src/client/state/app-state.js';

const startNewConversation = vi.fn();

vi.mock('../../src/client/api/client.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/client/api/client.js')>();
  return {
    ...actual,
    fetchHistory: vi.fn(async () => ({
      workspace: 'demo-torres',
      messages: [],
      canCorrect: false,
    })),
    startNewConversation: (...args: unknown[]) => startNewConversation(...args),
  };
});

async function flushUi(): Promise<void> {
  for (let index = 0; index < 4; index += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

describe('Nueva conversación', () => {
  beforeEach(() => {
    document.body.innerHTML = '<main id="main"></main>';
    setActiveWorkspace('demo-torres', { resetChat: true });
    setRoute('/chat');
    startNewConversation.mockReset();
  });

  async function mountWithMessages(): Promise<HTMLElement> {
    const main = document.querySelector('#main') as HTMLElement;
    renderChat(main);
    await flushUi();
    patchState({
      chatMessages: [
        { id: 'm1', kind: 'user', text: 'Pregunta antigua' },
        { id: 'm2', kind: 'assistant', text: 'Respuesta antigua', markdown: true },
      ],
      canCorrect: true,
    });
    return main;
  }

  it('asks before starting and clears the visible conversation after confirming', async () => {
    startNewConversation.mockResolvedValue({ conversationId: 'conversation.demo-torres.2' });
    const main = await mountWithMessages();
    const panel = main.querySelector('#new-conversation-panel') as HTMLElement;

    expect(panel.hidden).toBe(true);
    (main.querySelector('#chat-new-conversation') as HTMLButtonElement).click();
    expect(panel.hidden).toBe(false);
    expect(panel.textContent).toContain('se archivará');

    (main.querySelector('#new-conversation-cancel') as HTMLButtonElement).click();
    expect(panel.hidden).toBe(true);
    expect(startNewConversation).not.toHaveBeenCalled();

    (main.querySelector('#chat-new-conversation') as HTMLButtonElement).click();
    (main.querySelector('#new-conversation-confirm') as HTMLButtonElement).click();
    await flushUi();

    expect(startNewConversation).toHaveBeenCalledWith('demo-torres');
    expect(getState().chatMessages).toEqual([]);
    expect(getState().canCorrect).toBe(false);
    expect(getState().statusText).toBe('Nueva conversación iniciada. La anterior quedó archivada.');
    expect(panel.hidden).toBe(true);
  });

  it('keeps the conversation and reports when the server fails', async () => {
    startNewConversation.mockRejectedValue(new Error('boom'));
    const main = await mountWithMessages();

    (main.querySelector('#chat-new-conversation') as HTMLButtonElement).click();
    (main.querySelector('#new-conversation-confirm') as HTMLButtonElement).click();
    await flushUi();

    expect(getState().chatMessages).toHaveLength(2);
    expect(getState().statusText).toBe('No pudimos iniciar una nueva conversación.');
  });
});
