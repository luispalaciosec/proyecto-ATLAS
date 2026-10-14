/**
 * @vitest-environment jsdom
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  bindKnowledgeDialogRoot,
  renderKnowledge,
  resetKnowledgePageStateForTests,
} from '../../src/client/pages/knowledge.js';
import { getState, setActiveWorkspace, setRoute } from '../../src/client/state/app-state.js';

const fetchKnowledgeDocuments = vi.fn();
const deleteKnowledgeDocument = vi.fn();
const uploadKnowledgeDocument = vi.fn();

vi.mock('../../src/client/api/client.js', () => ({
  searchKnowledge: vi.fn(),
  createKnowledgeFolder: vi.fn(),
  fetchKnowledgeDocuments: (...args: unknown[]) => fetchKnowledgeDocuments(...args),
  deleteKnowledgeDocument: (...args: unknown[]) => deleteKnowledgeDocument(...args),
  uploadKnowledgeDocument: (...args: unknown[]) => uploadKnowledgeDocument(...args),
}));

async function flushUi(): Promise<void> {
  for (let index = 0; index < 5; index += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

const LIBRARY = {
  workspace: 'demo-torres',
  folders: ['General', 'Comercial'],
  total: 1,
  documents: [
    {
      documentId: 'doc.1',
      fileName: '01-politica-tarifas-y-excepciones.md',
      fileType: 'md',
      folder: 'Comercial',
      chunks: 2,
      uploadedAt: '2026-10-13T10:00:00.000Z',
      recordIds: ['r1', 'r2'],
    },
  ],
};

async function mountLibrary(): Promise<HTMLElement> {
  const main = document.querySelector('#main') as HTMLElement;
  renderKnowledge(main);
  await flushUi();
  return main;
}

function dialogButton(id: string): HTMLButtonElement {
  return document.querySelector(`#${id}`) as HTMLButtonElement;
}

describe('deleting and replacing library documents', () => {
  beforeEach(() => {
    document.body.innerHTML =
      '<div id="shell-body"><main id="main"></main></div><div id="shell-dialog-root"></div>';
    bindKnowledgeDialogRoot(document.querySelector('#shell-dialog-root') as HTMLElement);
    setActiveWorkspace('demo-torres', { resetChat: true });
    setRoute('/conocimiento');
    resetKnowledgePageStateForTests();
    fetchKnowledgeDocuments.mockReset().mockResolvedValue(LIBRARY);
    deleteKnowledgeDocument.mockReset();
    uploadKnowledgeDocument.mockReset();
  });

  it('asks for confirmation before deleting and reloads the library afterwards', async () => {
    deleteKnowledgeDocument.mockResolvedValue({ documentId: 'doc.1', fileName: 'x', deleted: 3 });
    const main = await mountLibrary();
    const loadsBefore = fetchKnowledgeDocuments.mock.calls.length;

    (main.querySelector('.knowledge-doc-card__delete') as HTMLButtonElement).click();
    await flushUi();

    expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain(
      '¿Eliminar «01-politica-tarifas-y-excepciones.md»?',
    );
    dialogButton('knowledge-confirm-cancel').click();
    await flushUi();
    expect(deleteKnowledgeDocument).not.toHaveBeenCalled();

    (main.querySelector('.knowledge-doc-card__delete') as HTMLButtonElement).click();
    await flushUi();
    dialogButton('knowledge-confirm-accept').click();
    await flushUi();

    expect(deleteKnowledgeDocument).toHaveBeenCalledWith('demo-torres', 'doc.1');
    expect(fetchKnowledgeDocuments.mock.calls.length).toBeGreaterThan(loadsBefore);
    expect(getState().statusText).toBe(
      '«01-politica-tarifas-y-excepciones.md» se eliminó de Conocimiento.',
    );
  });

  it('replaces by uploading first and deleting the old document only after success', async () => {
    uploadKnowledgeDocument.mockResolvedValue({ documentId: 'doc.2', chunks: 2 });
    deleteKnowledgeDocument.mockResolvedValue({ documentId: 'doc.1', fileName: 'x', deleted: 3 });
    const main = await mountLibrary();
    const input = main.querySelector('.knowledge-doc-card__replace-input') as HTMLInputElement;
    const file = new File(['# Política v4 ficticia'], '01-politica-v4.md', {
      type: 'text/markdown',
    });

    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    input.dispatchEvent(new Event('change'));
    await flushUi();
    dialogButton('knowledge-confirm-accept').click();
    await flushUi();

    expect(uploadKnowledgeDocument).toHaveBeenCalledWith(
      'demo-torres',
      file,
      undefined,
      'Comercial',
    );
    expect(deleteKnowledgeDocument).toHaveBeenCalledWith('demo-torres', 'doc.1');
    expect(uploadKnowledgeDocument.mock.invocationCallOrder[0]).toBeLessThan(
      deleteKnowledgeDocument.mock.invocationCallOrder[0]!,
    );
    expect(getState().statusText).toBe(
      '«01-politica-tarifas-y-excepciones.md» se reemplazó por «01-politica-v4.md».',
    );
  });

  it('keeps the old document when the replacement upload fails', async () => {
    uploadKnowledgeDocument.mockRejectedValue(new Error('upload failed'));
    const main = await mountLibrary();
    const input = main.querySelector('.knowledge-doc-card__replace-input') as HTMLInputElement;
    const file = new File(['x'], 'nuevo.md', { type: 'text/markdown' });

    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    input.dispatchEvent(new Event('change'));
    await flushUi();
    dialogButton('knowledge-confirm-accept').click();
    await flushUi();

    expect(deleteKnowledgeDocument).not.toHaveBeenCalled();
    expect(getState().statusText).toBe(
      'No pudimos subir «nuevo.md». El documento anterior se conserva sin cambios.',
    );
  });
});
