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

import { buildDecisionsCsv, csvCell } from '../src/lib/decisions-export/build-decisions-csv.js';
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

/** Minimal RFC 4180 parser for fully quoted cells (what the export writes). */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!;

    if (quoted) {
      if (char === '"' && text[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        cell += char;
      }
    } else if (char === '"') {
      quoted = true;
    } else if (char === ',') {
      row.push(cell);
      cell = '';
    } else if (char === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else if (char !== '\r') {
      cell += char;
    }
  }

  return rows;
}

describe('csvCell', () => {
  it.each([
    ['texto normal', '"texto normal"'],
    ['dice "hola"', '"dice ""hola"""'],
    ['=SUM(A1:A9)', `"'=SUM(A1:A9)"`],
    ['+34 600', `"'+34 600"`],
    ['-1', `"'-1"`],
    ['@usuario', `"'@usuario"`],
    ['\tcolumna', `"'\tcolumna"`],
    [8, '"8"'],
    [undefined, '""'],
  ] as const)('%j → %s', (value, expected) => {
    expect(csvCell(value)).toBe(expected);
  });

  it('neutralizes a formula stored in a decision note', async () => {
    const root = mkdtempSync(join(tmpdir(), 'atlas-csv-injection-'));

    try {
      const atlas = createAtlas({ memory: { storageFilePath: join(root, 'memory.json') } });
      await atlas.org.upsertEntity('Client', 'client.x', {
        legalName: 'Cliente Ficticio S.A.',
        segment: 'VIP',
        renewalActive: true,
      });
      await atlas.org.recordDecision(
        'record.decision.inyeccion',
        {
          subjectType: 'discount_request',
          clientLegalName: 'Cliente Ficticio S.A.',
          requestedPercent: 9,
          outcome: 'rejected',
          decidedBy: 'Gerente',
          decidedAt: '2026-09-01',
          notes: '=HYPERLINK("http://ejemplo.invalid","clic")',
        },
        'client.x',
        [],
      );

      const csv = await buildDecisionsCsv(atlas, DEMO_DAY);

      expect(csv).toContain(`"'=HYPERLINK(""http://ejemplo.invalid"",""clic"")"`);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('GET /api/decisions/export on the demo brand', () => {
  const savedCwd = process.cwd();
  const savedRoot = process.env.ATLAS_WORKSPACES_ROOT;
  let root = '';

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'atlas-decisions-export-'));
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

  it('downloads every decision, newest first, with review status and evidence', async () => {
    const app = createWebServer(new SessionStore(), { now: () => DEMO_DAY });

    await withServer(app, async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/decisions/export?workspace=${BRAND}`);
      const bytes = new Uint8Array(await response.clone().arrayBuffer());
      // fetch's text() strips the BOM when decoding, so check the raw bytes.
      const text = await response.text();

      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toBe('text/csv; charset=utf-8');
      expect(response.headers.get('content-disposition')).toBe(
        'attachment; filename="decisiones-demo-torres-2026-10-13.csv"',
      );
      expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);

      const [header, ...rows] = parseCsv(text);
      expect(header).toEqual([
        'ID decisión',
        'Cliente',
        'Tipo',
        'Resultado de la decisión',
        '% solicitado',
        '% aprobado',
        'Decidido por',
        'Fecha de decisión',
        'Notas',
        'Fecha de revisión',
        'Estado de revisión',
        'Resultado registrado',
        'Resultados a 90 días',
        'Evidencias citadas',
      ]);
      expect(rows.map((row) => row[0])).toEqual([
        'record.decision.agroexport-2026-09',
        'record.decision.pacifico-2026-07',
        'record.decision.andina-2026-07',
        'record.decision.agroexport-2026-06',
        'record.decision.pacifico-2026-05',
        'record.decision.andina-2026-03',
      ]);

      const byId = Object.fromEntries(rows.map((row) => [row[0], row]));
      expect(byId['record.decision.andina-2026-07']).toEqual(
        expect.arrayContaining([
          'Importadora Andina Demo S.A.',
          'aprobada',
          '12',
          '7',
          '2026-09-30',
          'Con resultado',
          'Sí',
        ]),
      );
      expect(byId['record.decision.andina-2026-07']?.[12]).toContain('margen quedo en 5,8%');
      expect(byId['record.decision.andina-2026-07']?.[13]).toContain(
        'record.evidence.resultado-andina-2026-07',
      );
      expect(byId['record.decision.agroexport-2026-06']).toEqual(
        expect.arrayContaining(['rechazada', 'Vencida', 'No']),
      );
    });
  });
});
