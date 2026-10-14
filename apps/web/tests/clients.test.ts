import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadOrCreateBrandProfile, resolveWorkspacePaths } from '@atlas/cli';
import type { Express } from 'express';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { ClientDetailProduct, ClientsResponseProduct } from '../src/presentation/clients.js';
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

describe('client pages API on the demo brand', () => {
  const savedCwd = process.cwd();
  const savedRoot = process.env.ATLAS_WORKSPACES_ROOT;
  let root = '';

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'atlas-clients-'));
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

  it('lists clients with pending reviews first', async () => {
    const app = createWebServer(new SessionStore(), { now: () => DEMO_DAY });

    await withServer(app, async (baseUrl) => {
      const data = (await (
        await fetch(`${baseUrl}/api/clients?workspace=${BRAND}`)
      ).json()) as ClientsResponseProduct;

      expect(data.clients).toEqual([
        {
          id: 'client.agroexport-costa-demo',
          legalName: 'Agroexport Costa Demo S.A.',
          segment: 'STANDARD',
          renewalActive: false,
          decisions: 2,
          pendingReviews: 1,
          lastDecisionAt: '2026-09-10',
        },
        {
          id: 'client.comercial-pacifico-demo',
          legalName: 'Comercial del Pacifico Demo S.A.',
          segment: 'STANDARD',
          renewalActive: true,
          decisions: 2,
          pendingReviews: 1,
          lastDecisionAt: '2026-07-25',
        },
        {
          id: 'client.importadora-andina-demo',
          legalName: 'Importadora Andina Demo S.A.',
          segment: 'VIP',
          renewalActive: true,
          decisions: 2,
          pendingReviews: 0,
          lastDecisionAt: '2026-07-02',
        },
      ]);
    });
  });

  it('returns a client page with policy, decision timeline, notes and cited evidence', async () => {
    const app = createWebServer(new SessionStore(), { now: () => DEMO_DAY });

    await withServer(app, async (baseUrl) => {
      const response = await fetch(
        `${baseUrl}/api/clients/detail?workspace=${BRAND}&clientId=client.importadora-andina-demo`,
      );
      const data = (await response.json()) as ClientDetailProduct;

      expect(response.status).toBe(200);
      expect(data.policies).toEqual([
        {
          id: 'policy.discount.flete-pesado',
          policyCode: 'TARIFA-CARGA-STD',
          autonomousMaxPercent: 5,
          approverRoles: ['Gerente Comercial'],
        },
      ]);
      expect(data.decisions.map((decision) => decision.decisionId)).toEqual([
        'record.decision.andina-2026-07',
        'record.decision.andina-2026-03',
      ]);

      const july = data.decisions[0]!;
      expect(july.status).toBe('with_result');
      expect(july.notes).toContain('Segunda excepcion en 4 meses');
      expect(july.evidence.map((evidence) => [evidence.id, evidence.isResult])).toEqual(
        expect.arrayContaining([
          ['record.evidence.politica-tarifas-v3', false],
          ['record.evidence.resultado-andina-2026-07', true],
        ]),
      );
      expect(july.evidence.find((evidence) => evidence.isResult)?.recordedBy).toBe(
        'Gerencia Comercial',
      );
    });
  });

  it('answers 404 with a readable message for an unknown client', async () => {
    const app = createWebServer(new SessionStore(), { now: () => DEMO_DAY });

    await withServer(app, async (baseUrl) => {
      const response = await fetch(
        `${baseUrl}/api/clients/detail?workspace=${BRAND}&clientId=client.no-existe`,
      );

      expect(response.status).toBe(404);
      expect(((await response.json()) as { error: string }).error).toBe(
        'No encontramos ese cliente en esta marca.',
      );
    });
  });
});
