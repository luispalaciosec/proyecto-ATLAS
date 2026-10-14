import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { AtlasContextBuilder } from '@atlas/sdk';
import type { Express } from 'express';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createWebServer } from '../src/server.js';
import { SessionStore } from '../src/session-store.js';
import { readFixture } from './fixtures/fixture-utils.js';

const POLICY_FILE = '01-politica-tarifas-y-excepciones.md';

async function withServer<T>(app: Express, run: (baseUrl: string) => Promise<T>): Promise<T> {
  const server: Server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;

  try {
    return await run(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe('DELETE /api/knowledge/documents/:documentId', () => {
  const savedCwd = process.cwd();
  const savedMemoryFile = process.env.ATLAS_MEMORY_FILE;
  let root = '';

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'atlas-knowledge-delete-'));
    process.chdir(root);
    mkdirSync(join(root, '.atlas', 'workspaces'), { recursive: true });
    delete process.env.ATLAS_MEMORY_FILE;
  });

  afterEach(() => {
    process.chdir(savedCwd);
    if (savedMemoryFile !== undefined) {
      process.env.ATLAS_MEMORY_FILE = savedMemoryFile;
    }
    rmSync(root, { recursive: true, force: true });
  });

  it('removes every record of the document, from the library and from what the model sees', async () => {
    const store = new SessionStore();
    const policy = await store.uploadKnowledgeDocument(
      undefined,
      POLICY_FILE,
      readFixture(POLICY_FILE),
    );
    const sample = await store.uploadKnowledgeDocument(
      undefined,
      'sample.md',
      readFixture('sample.md'),
    );

    expect((await store.searchKnowledge(undefined, 'revisan 90 días')).total).toBeGreaterThan(0);

    await withServer(createWebServer(store), async (baseUrl) => {
      const response = await fetch(
        `${baseUrl}/api/knowledge/documents/${encodeURIComponent(policy.documentId)}`,
        { method: 'DELETE' },
      );

      expect(response.status).toBe(200);
      // Its fragments plus its KnowledgeObject record.
      await expect(response.json()).resolves.toEqual({
        documentId: policy.documentId,
        fileName: POLICY_FILE,
        deleted: policy.chunks + 1,
      });

      const again = await fetch(
        `${baseUrl}/api/knowledge/documents/${encodeURIComponent(policy.documentId)}`,
        { method: 'DELETE' },
      );
      expect(again.status).toBe(404);
      expect(((await again.json()) as { error: string }).error).toBe(
        'Ese documento ya no está en Conocimiento.',
      );
    });

    // The running session no longer offers it to the model either.
    const live = await AtlasContextBuilder.build({
      goal: '¿Cuándo se revisan las excepciones aprobadas según la política de tarifas?',
      atlas: (await store.getOrCreate(undefined)).client,
    });
    expect(live.systemPrompt).not.toContain(`[Documento: ${POLICY_FILE}`);

    // A fresh store reads from disk: the deletion persisted and the other document is intact.
    const restarted = new SessionStore();
    const library = await restarted.listKnowledgeDocuments(undefined);
    expect(library.documents.map((document) => document.documentId)).toEqual([sample.documentId]);

    const session = await restarted.getOrCreate(undefined);
    const { records } = await session.client.memory.listRecords();
    expect(records.some((record) => record.metadata.documentId === policy.documentId)).toBe(false);

    const context = await AtlasContextBuilder.build({
      goal: '¿Cuándo se revisan las excepciones aprobadas según la política de tarifas?',
      atlas: session.client,
    });
    expect(context.systemPrompt).not.toContain(`[Documento: ${POLICY_FILE}`);
    expect(context.systemPrompt).not.toContain('se revisan a los 90 días');
  });
});
