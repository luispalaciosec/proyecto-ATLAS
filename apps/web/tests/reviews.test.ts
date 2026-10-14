import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadOrCreateBrandProfile, resolveWorkspacePaths } from '@atlas/cli';
import { createAtlas } from '@atlas/sdk';
import type { Express } from 'express';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { buildReviews, localToday, reviewStatus } from '../src/lib/reviews/build-reviews.js';
import type { ReviewsResponseProduct } from '../src/presentation/reviews.js';
import { createWebServer } from '../src/server.js';
import { SessionStore } from '../src/session-store.js';

const SEED_SCRIPT = fileURLToPath(
  new URL('../../../scripts/demo/seed-demo-torres.mjs', import.meta.url),
);
const BRAND = 'demo-torres';
// Noon UTC: the same calendar day in every time zone from UTC-11 to UTC+11.
const DEMO_DAY = new Date('2026-10-13T12:00:00.000Z');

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

describe('reviewStatus', () => {
  it.each([
    [false, 15, 'on_track'],
    [false, 14, 'due_soon'],
    [false, 0, 'due_soon'],
    [false, -1, 'overdue'],
    [false, undefined, 'invalid_date'],
    [true, -30, 'with_result'],
    [true, undefined, 'with_result'],
  ] as const)('hasResult=%s, days=%s → %s', (hasResult, days, expected) => {
    expect(reviewStatus(hasResult, days)).toBe(expected);
  });
});

describe('buildReviews', () => {
  let root = '';

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'atlas-reviews-'));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('computes review dates, statuses and recorded results by id prefix or source label', async () => {
    const atlas = createAtlas({ memory: { storageFilePath: join(root, 'memory.json') } });

    await atlas.org.upsertEntity('Client', 'client.ficticio', {
      legalName: 'Cliente Ficticio S.A.',
      segment: 'VIP',
      renewalActive: true,
    });

    const evidence = [
      ['record.evidence.resultado-a', { content: 'Resultado ficticio A' }],
      [
        'record.evidence.medicion-b',
        { content: 'Resultado ficticio B', sourceLabel: 'resultado-90-dias' },
      ],
      ['record.evidence.contexto-c', { content: 'Contexto ficticio C' }],
    ] as const;

    for (const [id, fields] of evidence) {
      await atlas.org.storeEvidence(id, { sourceType: 'manual', recordedBy: 'Test', ...fields });
    }

    const decide = (id: string, decidedAt: string, evidenceIds: string[]) =>
      atlas.org.recordDecision(
        id,
        {
          subjectType: 'discount_request',
          clientLegalName: 'Cliente Ficticio S.A.',
          requestedPercent: 10,
          outcome: 'approved',
          approvedPercent: 6,
          decidedBy: 'Gerente',
          decidedAt,
        },
        'client.ficticio',
        evidenceIds,
      );

    await decide('record.decision.con-prefijo', '2026-01-10', ['record.evidence.resultado-a']);
    await decide('record.decision.con-etiqueta', '2026-01-11', ['record.evidence.medicion-b']);
    await decide('record.decision.limite-14', '2026-07-29', ['record.evidence.contexto-c']); // review 2026-10-27
    await decide('record.decision.limite-15', '2026-07-30', []); // review 2026-10-28
    await decide('record.decision.ayer', '2026-07-14', []); // review 2026-10-12
    await decide('record.decision.fecha-rara', '13/07/2026', []);
    await decide('record.decision.fecha-imposible', '2026-02-31', []);

    const result = await buildReviews(atlas, 'default', DEMO_DAY);
    const byId = Object.fromEntries(result.items.map((item) => [item.decisionId, item]));

    expect(result.today).toBe('2026-10-13');
    expect(byId['record.decision.con-prefijo']).toMatchObject({
      status: 'with_result',
      reviewDate: '2026-04-10',
      results: [{ id: 'record.evidence.resultado-a', label: 'Resultado ficticio A' }],
    });
    expect(byId['record.decision.con-etiqueta']).toMatchObject({
      status: 'with_result',
      results: [{ id: 'record.evidence.medicion-b', label: 'Resultado ficticio B' }],
    });
    expect(byId['record.decision.limite-14']).toMatchObject({
      status: 'due_soon',
      reviewDate: '2026-10-27',
      daysUntilReview: 14,
      results: [],
    });
    expect(byId['record.decision.limite-15']).toMatchObject({
      status: 'on_track',
      daysUntilReview: 15,
    });
    expect(byId['record.decision.ayer']).toMatchObject({ status: 'overdue', daysUntilReview: -1 });
    expect(byId['record.decision.fecha-rara']?.status).toBe('invalid_date');
    expect(byId['record.decision.fecha-rara']?.reviewDate).toBeUndefined();
    expect(byId['record.decision.fecha-imposible']?.status).toBe('invalid_date');

    expect(result.items.map((item) => item.status)).toEqual([
      'overdue',
      'due_soon',
      'on_track',
      'invalid_date',
      'invalid_date',
      'with_result',
      'with_result',
    ]);
    expect(result.counts).toEqual({
      overdue: 1,
      due_soon: 1,
      on_track: 1,
      invalid_date: 2,
      with_result: 2,
    });
  });
});

describe('GET /api/reviews on the demo brand', () => {
  const savedCwd = process.cwd();
  const savedRoot = process.env.ATLAS_WORKSPACES_ROOT;
  let root = '';

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'atlas-reviews-api-'));
    process.chdir(root);
    process.env.ATLAS_WORKSPACES_ROOT = join(root, '.atlas', 'workspaces');
    loadOrCreateBrandProfile(
      resolveWorkspacePaths(BRAND, process.env.ATLAS_WORKSPACES_ROOT),
      'Demo Torres',
    );
  });

  afterEach(() => {
    process.chdir(savedCwd);
    if (savedRoot === undefined) {
      delete process.env.ATLAS_WORKSPACES_ROOT;
    } else {
      process.env.ATLAS_WORKSPACES_ROOT = savedRoot;
    }
    rmSync(root, { recursive: true, force: true });
  });

  it('shows the four states for the seeded demo data during the demo week', async () => {
    execFileSync(process.execPath, [SEED_SCRIPT, '--brand', BRAND], {
      cwd: root,
      env: { ...process.env, ATLAS_WEB_PORT: '1' },
    });

    const app = createWebServer(new SessionStore(), { now: () => DEMO_DAY });

    await withServer(app, async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/reviews?workspace=${BRAND}`);
      const data = (await response.json()) as ReviewsResponseProduct;
      const statusOf = Object.fromEntries(data.items.map((item) => [item.decisionId, item.status]));

      expect(response.status).toBe(200);
      expect(data.counts).toEqual({
        overdue: 1,
        due_soon: 1,
        on_track: 1,
        invalid_date: 0,
        with_result: 3,
      });
      expect(statusOf).toEqual({
        'record.decision.agroexport-2026-06': 'overdue',
        'record.decision.pacifico-2026-07': 'due_soon',
        'record.decision.agroexport-2026-09': 'on_track',
        'record.decision.andina-2026-03': 'with_result',
        'record.decision.pacifico-2026-05': 'with_result',
        'record.decision.andina-2026-07': 'with_result',
      });
      expect(
        data.items.find((item) => item.decisionId === 'record.decision.pacifico-2026-07'),
      ).toMatchObject({
        reviewDate: '2026-10-23',
        daysUntilReview: 10,
      });
    });
  });
});

describe('today on the server calendar', () => {
  const savedTz = process.env.TZ;

  afterEach(() => {
    if (savedTz === undefined) {
      delete process.env.TZ;
    } else {
      process.env.TZ = savedTz;
    }
  });

  it('uses the local date in the evening of a time zone behind UTC', () => {
    process.env.TZ = 'America/Guayaquil'; // UTC-5, no DST
    // 2026-10-14 02:30 UTC is still 2026-10-13 21:30 in Ecuador.
    const evening = new Date('2026-10-14T02:30:00.000Z');

    expect(new Date(localToday(evening)).toISOString().slice(0, 10)).toBe('2026-10-13');
  });

  it('uses the local date just after midnight in a time zone ahead of UTC', () => {
    process.env.TZ = 'Asia/Tokyo'; // UTC+9
    // 2026-10-13 16:00 UTC is already 2026-10-14 01:00 in Tokyo.
    const night = new Date('2026-10-13T16:00:00.000Z');

    expect(new Date(localToday(night)).toISOString().slice(0, 10)).toBe('2026-10-14');
  });
});

describe('POST /api/reviews/result', () => {
  const savedCwd = process.cwd();
  const savedRoot = process.env.ATLAS_WORKSPACES_ROOT;
  let root = '';

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'atlas-review-result-'));
    process.chdir(root);
    process.env.ATLAS_WORKSPACES_ROOT = join(root, '.atlas', 'workspaces');
    loadOrCreateBrandProfile(
      resolveWorkspacePaths(BRAND, process.env.ATLAS_WORKSPACES_ROOT),
      'Demo Torres',
    );
    execFileSync(process.execPath, [SEED_SCRIPT, '--brand', BRAND], {
      cwd: root,
      env: { ...process.env, ATLAS_WEB_PORT: '1' },
    });
  });

  afterEach(() => {
    process.chdir(savedCwd);
    if (savedRoot === undefined) {
      delete process.env.ATLAS_WORKSPACES_ROOT;
    } else {
      process.env.ATLAS_WORKSPACES_ROOT = savedRoot;
    }
    rmSync(root, { recursive: true, force: true });
  });

  async function post(baseUrl: string, body: Record<string, unknown>) {
    const response = await fetch(`${baseUrl}/api/reviews/result`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ workspace: BRAND, ...body }),
    });

    return { status: response.status, json: (await response.json()) as Record<string, unknown> };
  }

  it('records the result, links it to the decision and keeps it after a restart', async () => {
    const app = createWebServer(new SessionStore(), { now: () => DEMO_DAY });

    await withServer(app, async (baseUrl) => {
      const first = await post(baseUrl, {
        decisionId: 'record.decision.agroexport-2026-06',
        content: 'Resultado ficticio: el cliente <b>aceptó</b> la tarifa estándar.',
        recordedBy: 'Gerencia Comercial',
      });
      const reviews = first.json.reviews as ReviewsResponseProduct;
      const item = reviews.items.find(
        (entry) => entry.decisionId === 'record.decision.agroexport-2026-06',
      );

      expect(first.status).toBe(201);
      expect(first.json.evidenceId).toBe('record.evidence.resultado-agroexport-2026-06');
      expect(item).toMatchObject({
        status: 'with_result',
        results: [
          {
            id: 'record.evidence.resultado-agroexport-2026-06',
            label: 'Resultado ficticio: el cliente <b>aceptó</b> la tarifa estándar.',
          },
        ],
      });
      expect(reviews.counts.overdue).toBe(0);
      expect(reviews.counts.with_result).toBe(4);

      const second = await post(baseUrl, {
        decisionId: 'record.decision.agroexport-2026-06',
        content: 'Segunda medición ficticia.',
      });
      expect(second.json.evidenceId).toBe('record.evidence.resultado-agroexport-2026-06-2');
    });

    // A fresh store reads the brand memory from disk: the result is still there and the org
    // tools see it as cited evidence.
    const restarted = new SessionStore();
    const session = await restarted.getOrCreate(BRAND);
    const history = await session.client.org.resolveDecisionHistoryWithEvidence(
      'Agroexport Costa Demo S.A.',
    );
    const june = history.find(
      (entry) => entry.decision.metadata.entityId === 'record.decision.agroexport-2026-06',
    );

    expect(june?.evidence.map((record) => record.metadata.entityId)).toEqual(
      expect.arrayContaining([
        'record.evidence.resultado-agroexport-2026-06',
        'record.evidence.resultado-agroexport-2026-06-2',
      ]),
    );
  });

  it.each([
    [
      { decisionId: 'record.decision.agroexport-2026-06', content: '   ' },
      400,
      'Escribe el resultado',
    ],
    [{ decisionId: '../../etc', content: 'x' }, 400, 'no es válida'],
    [{ decisionId: 'record.decision.no-existe', content: 'x' }, 404, 'No encontramos esa decisión'],
    [
      { decisionId: 'record.decision.agroexport-2026-06', content: 'x'.repeat(2001) },
      400,
      'no puede superar 2000',
    ],
  ])('rejects invalid input with a readable message (%#)', async (body, status, message) => {
    const app = createWebServer(new SessionStore(), { now: () => DEMO_DAY });

    await withServer(app, async (baseUrl) => {
      const result = await post(baseUrl, body);

      expect(result.status).toBe(status);
      expect(String(result.json.error)).toContain(message);
    });
  });
});
