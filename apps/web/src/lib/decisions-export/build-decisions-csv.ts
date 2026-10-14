import type { Atlas } from '@atlas/sdk';

import { t } from '../../i18n/index.js';
import { readStringField, recordEntityId, recordText } from '../org-records/read-record.js';
import {
  buildReviewItem,
  isResultEvidence,
  listDecisionRecords,
  localToday,
} from '../reviews/build-reviews.js';

/**
 * CSV export of every decision with its review status and cited evidence (audit trail).
 * RFC 4180 quoting, UTF-8 with BOM so spreadsheet apps detect the encoding, and cells that a
 * spreadsheet would run as a formula (= + - @, tab, CR) are prefixed with an apostrophe.
 */

const FORMULA_PREFIX = /^[=+\-@\t\r]/;
const UTF8_BOM = '﻿';

export function csvCell(value: string | number | undefined): string {
  const text = value === undefined ? '' : String(value);
  const safe = FORMULA_PREFIX.test(text) ? `'${text}` : text;

  return `"${safe.replace(/"/g, '""')}"`;
}

function csvRow(values: readonly (string | number | undefined)[]): string {
  return values.map(csvCell).join(',');
}

const HEADER_KEYS = [
  'decisionId',
  'client',
  'subjectType',
  'outcome',
  'requestedPercent',
  'approvedPercent',
  'decidedBy',
  'decidedAt',
  'notes',
  'reviewDate',
  'reviewStatus',
  'hasResult',
  'results',
  'evidenceIds',
] as const;

export async function buildDecisionsCsv(atlas: Atlas, now: Date): Promise<string> {
  const today = localToday(now);
  const lines = [csvRow(HEADER_KEYS.map((key) => t(`exportCsv.columns.${key}`)))];
  const rows: { decidedAt: string; line: string }[] = [];

  for (const decision of await listDecisionRecords(atlas)) {
    const { item, evidence } = await buildReviewItem(atlas, decision, today);
    const results = evidence.filter(isResultEvidence);
    const outcome =
      item.outcome === 'approved'
        ? t('exportCsv.approved')
        : item.outcome === 'rejected'
          ? t('exportCsv.rejected')
          : '';

    rows.push({
      decidedAt: item.decidedAt,
      line: csvRow([
        item.decisionId,
        item.clientLegalName,
        item.subjectType,
        outcome,
        item.requestedPercent,
        item.approvedPercent,
        item.decidedBy,
        item.decidedAt,
        readStringField(recordText(decision), 'notes'),
        item.reviewDate,
        t(`reviews.status.${item.status}`),
        results.length > 0 ? t('exportCsv.yes') : t('exportCsv.no'),
        results.map((record) => readStringField(recordText(record), 'content') ?? '').join(' | '),
        evidence.map(recordEntityId).join(' | '),
      ]),
    });
  }

  rows.sort((a, b) => b.decidedAt.localeCompare(a.decidedAt));

  return `${UTF8_BOM}${[...lines, ...rows.map((row) => row.line)].join('\r\n')}\r\n`;
}

/** File name: decisiones-<workspace>-<YYYY-MM-DD>.csv, limited to safe characters. */
export function decisionsCsvFileName(workspace: string, now: Date): string {
  const date = new Date(localToday(now)).toISOString().slice(0, 10);
  const slug = workspace.replace(/[^A-Za-z0-9-]/g, '-').slice(0, 60) || 'general';

  return `decisiones-${slug}-${date}.csv`;
}
