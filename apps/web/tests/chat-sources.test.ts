import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadOrCreateBrandProfile, resolveWorkspacePaths } from '@atlas/cli';
import { createAtlas, type LlmProvider } from '@atlas/sdk';
import type { Express } from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ChatSourcesBuilder } from '../src/lib/chat-sources/build-chat-sources.js';
import type { ChatSourceProduct, ChatSourcesProduct } from '../src/presentation/chat-sources.js';
import { createWebServer } from '../src/server.js';
import { SessionStore } from '../src/session-store.js';
import { readFixture } from './fixtures/fixture-utils.js';

const SEED_SCRIPT = fileURLToPath(
  new URL('../../../scripts/demo/seed-demo-torres.mjs', import.meta.url),
);
const BRAND = 'demo-torres';
const ANDINA = 'Importadora Andina Demo S.A.';
const POLICY_FILE = '01-politica-tarifas-y-excepciones.md';
const realFetch = globalThis.fetch;

type ToolCall = { readonly name: string; readonly arguments: Record<string, unknown> };

/** Scripted provider: one tool call per goal, then a short final answer. No network. */
function scriptedProvider(toolFor: (goal: string) => ToolCall): LlmProvider {
  let callIndex = 0;

  return {
    id: 'fake',
    async complete(request: Parameters<LlmProvider['complete']>[0]) {
      callIndex += 1;
      const last = request.messages[request.messages.length - 1];
      const usage = { inputTokens: 1, outputTokens: 1 };

      if (last?.role === 'user') {
        return {
          message: {
            role: 'assistant',
            content: '',
            toolCalls: [{ id: `call_${callIndex}`, ...toolFor(last.content) }],
          },
          stopReason: 'tool_use',
          usage,
        };
      }

      return {
        message: { role: 'assistant', content: 'Respuesta ficticia.' },
        stopReason: 'end_turn',
        usage,
      };
    },
  };
}

const TOOL_BY_GOAL: Record<string, ToolCall> = {
  D2: {
    name: 'org_evaluate_discount',
    arguments: { clientLegalName: ANDINA, requestedPercent: 10 },
  },
  D3: {
    name: 'org_resolve_decision',
    arguments: { clientLegalName: ANDINA, subjectType: 'discount_request', includeHistory: true },
  },
  D4: { name: 'memory_search', arguments: { query: 'revisión excepciones aprobadas 90 días' } },
};

const GOALS = {
  D2: `¿Puedo dar un 10% de descuento a ${ANDINA}?`,
  D3: `¿Qué decisiones hemos tomado con ${ANDINA}? Incluye el historial.`,
  D4: '¿Qué dice la política de tarifas sobre las excepciones y cómo se revisan?',
} as const;

function toolForGoal(goal: string): ToolCall {
  const key = (Object.keys(GOALS) as (keyof typeof GOALS)[]).find((name) => GOALS[name] === goal);
  return TOOL_BY_GOAL[key ?? 'D4']!;
}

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

function idsOf(list: readonly ChatSourceProduct[]): string[] {
  return list.map((source) => source.id);
}

describe('chat sources (Fuentes)', () => {
  const savedCwd = process.cwd();
  const savedEnv = { ...process.env };
  let root = '';

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'atlas-chat-sources-'));
    process.chdir(root);
    loadOrCreateBrandProfile(
      resolveWorkspacePaths(BRAND, join(root, '.atlas', 'workspaces')),
      'Demo Torres',
    );
    process.env.ATLAS_WORKSPACES_ROOT = join(root, '.atlas', 'workspaces');
    for (const key of [
      'ATLAS_LLM_API_KEY',
      'ATLAS_LLM_MODEL',
      'ATLAS_LLM_PROVIDER',
      'ATLAS_LLM_BASE_URL',
    ]) {
      delete process.env[key];
    }
    // Only the local test server may be reached.
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        if (String(input).startsWith('http://127.0.0.1:')) {
          return realFetch(input, init);
        }
        throw new Error(`network disabled in tests: ${String(input)}`);
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    process.chdir(savedCwd);
    process.env = { ...savedEnv };
    rmSync(root, { recursive: true, force: true });
  });

  it('lists the records and documents of each turn and keeps them after a reload', async () => {
    // Org data from the demo script (separate process, no network), then the policy document.
    execFileSync(process.execPath, [SEED_SCRIPT, '--brand', BRAND], {
      cwd: root,
      env: { ...process.env, ATLAS_WEB_PORT: '1' },
    });

    const provider = scriptedProvider(toolForGoal);
    const store = new SessionStore({
      resolveLlmOptions: () => ({ provider, apiKey: 'fake', model: 'fake' }),
    });
    await store.uploadKnowledgeDocument(BRAND, POLICY_FILE, readFixture(POLICY_FILE));

    const sourcesByTurn: Record<string, ChatSourcesProduct> = {};

    await withServer(createWebServer(store), async (baseUrl) => {
      for (const [turn, goal] of Object.entries(GOALS)) {
        const response = await fetch(`${baseUrl}/api/chat`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ goal, workspace: BRAND }),
        });
        const payload = (await response.json()) as { mode: string; sources?: ChatSourcesProduct };

        expect(payload.mode).toBe('llm');
        expect(payload.sources).toBeDefined();
        sourcesByTurn[turn] = payload.sources!;
      }
    });

    const d2 = sourcesByTurn.D2!;
    expect(idsOf(d2.tools)).toEqual(
      expect.arrayContaining([
        'client.importadora-andina-demo',
        'policy.discount.flete-pesado',
        'rule.approval.comercial',
      ]),
    );
    expect(d2.tools.find((source) => source.kind === 'policy')).toMatchObject({
      label: 'TARIFA-CARGA-STD',
      detail: 'límite autónomo 5%',
    });
    expect(d2.tools.find((source) => source.kind === 'rule')?.label).toBe('Gerente Comercial');

    const d3 = sourcesByTurn.D3!;
    expect(d3.tools.filter((source) => source.kind === 'decision')).toEqual([
      expect.objectContaining({
        id: 'record.decision.andina-2026-07',
        detail: '2026-07-02 · aprobada 7%',
      }),
      expect.objectContaining({
        id: 'record.decision.andina-2026-03',
        detail: '2026-03-12 · aprobada 6%',
      }),
    ]);
    expect(idsOf(d3.tools)).toEqual(
      expect.arrayContaining([
        'record.evidence.resultado-andina-2026-07',
        'record.evidence.caso-carga-pesada-2026-03',
      ]),
    );

    const d4 = sourcesByTurn.D4!;
    const allD4 = [...d4.tools, ...d4.context];
    expect(
      allD4.filter((source) => source.kind === 'document').map((source) => source.label),
    ).toContain(POLICY_FILE);
    expect(allD4.find((source) => source.kind === 'document')?.detail).toMatch(
      /^fragmento \d+\/2$/,
    );

    // Never Relationship/Version/KnowledgeObject noise.
    for (const turn of Object.values(sourcesByTurn)) {
      for (const source of [...turn.tools, ...turn.context]) {
        expect(source.id).not.toMatch(/^(relationship|version)\./);
      }
    }

    // A new store (= page reload / server restart) serves the same sources from conversation.json.
    const reloaded = new SessionStore({
      resolveLlmOptions: () => ({ provider, apiKey: 'fake', model: 'fake' }),
    });

    await withServer(createWebServer(reloaded), async (baseUrl) => {
      const history = (await (await fetch(`${baseUrl}/api/history?workspace=${BRAND}`)).json()) as {
        messages: { role: string; sources?: ChatSourcesProduct }[];
      };
      const assistant = history.messages.filter((message) => message.role === 'assistant');

      expect(assistant).toHaveLength(3);
      expect(assistant.map((message) => message.sources)).toEqual([
        sourcesByTurn.D2,
        sourcesByTurn.D3,
        sourcesByTurn.D4,
      ]);
      expect(
        history.messages
          .filter((message) => message.role === 'user')
          .every((message) => message.sources === undefined),
      ).toBe(true);
    });
  });

  it('identifies unlabeled legacy fragments and truncated org records in the automatic context', async () => {
    const atlas = createAtlas({ memory: { storageFilePath: join(root, 'memory.json') } });
    const legacyText = `Documento antiguo sin etiqueta. ${'Texto ficticio de la política. '.repeat(60)}`;

    await atlas.memory.storeContent({
      content: legacyText,
      recordType: 'document',
      metadata: { fileName: 'politica-antigua.md', chunkIndex: 0, totalChunks: 1 },
    });

    const truncatedDecision =
      '{"entityId":"record.decision.ficticia-1","recordType":"Decision","subjectType":"discount_request","clientLegalName":"Cliente Ficticio S.A.","requestedPercent":12,"outcome":"approved","approvedPercent":7,"decidedBy":"Gerente","decidedAt":"2026-07-02","notes":"Texto largo que se cort…';
    const relationship = '{"sourceRecord":"a","targetRecord":"b","relationshipType":"reference"}';

    const sources = await new ChatSourcesBuilder(atlas).build(
      [],
      [`${legacyText.slice(0, 1199)}…`, truncatedDecision, relationship],
    );

    expect(sources.tools).toEqual([]);
    expect(sources.context).toEqual([
      {
        kind: 'document',
        id: 'politica-antigua.md#1',
        label: 'politica-antigua.md',
        detail: 'fragmento 1/1',
      },
      {
        kind: 'decision',
        id: 'record.decision.ficticia-1',
        label: 'Cliente Ficticio S.A.',
        detail: '2026-07-02 · aprobada 7%',
      },
    ]);
  });

  it('marks records written in the turn and ignores tool calls it cannot rebuild', async () => {
    const atlas = createAtlas({ memory: { storageFilePath: join(root, 'memory.json') } });

    const sources = await new ChatSourcesBuilder(atlas).build(
      [
        { role: 'user', content: 'Registra la decisión' },
        {
          role: 'assistant',
          content: '',
          toolCalls: [
            {
              id: 'c1',
              name: 'org_record_decision',
              arguments: {
                entityId: 'record.decision.nueva',
                targetEntityId: 'client.x',
                content: {
                  subjectType: 'discount_request',
                  clientLegalName: 'Cliente Ficticio S.A.',
                  requestedPercent: 9,
                  outcome: 'rejected',
                  decidedBy: 'Gerente',
                  decidedAt: '2026-10-01',
                },
              },
            },
            {
              id: 'c2',
              name: 'org_evaluate_discount',
              arguments: { clientLegalName: 'No existe S.A.' },
            },
          ],
        },
      ],
      [],
    );

    expect(sources.tools).toEqual([
      {
        kind: 'decision',
        id: 'record.decision.nueva',
        label: 'Cliente Ficticio S.A.',
        detail: '2026-10-01 · rechazada (pedía 9%)',
        written: true,
      },
    ]);
  });
});
