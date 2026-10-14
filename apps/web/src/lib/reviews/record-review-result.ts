import type { Atlas } from '@atlas/sdk';

import { t } from '../../i18n/index.js';
import {
  RESULT_EVIDENCE_ID_PREFIX,
  RESULT_EVIDENCE_SOURCE_LABEL,
} from '../../presentation/reviews.js';
import { latestByEntityId, recordEntityId, type StoredRecord } from '../org-records/read-record.js';
import { listDecisionRecords } from './build-reviews.js';

/**
 * Records the 90-day result of a decision from the web: a new Evidence record following the
 * "result" convention (id prefix + sourceLabel) cited by the decision. Uses the same public
 * calls as the org_record_evidence / org_link_entities tools; the decision itself is
 * immutable and is not modified.
 */

const MAX_RESULT_LENGTH = 2000;
const MAX_RECORDED_BY_LENGTH = 120;
const DEFAULT_RECORDED_BY = 'ATLAS Web';
const SAFE_ENTITY_ID = /^[A-Za-z0-9._-]{1,200}$/;

export class ReviewResultError extends Error {
  readonly statusCode: number;

  constructor(statusCode: number, message: string) {
    super(message);
    this.name = 'ReviewResultError';
    this.statusCode = statusCode;
  }
}

export interface ReviewResultInput {
  readonly decisionId: unknown;
  readonly content: unknown;
  readonly recordedBy?: unknown;
}

function readText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export async function recordReviewResult(
  atlas: Atlas,
  input: ReviewResultInput,
  now: Date,
): Promise<string> {
  const decisionId = readText(input.decisionId);
  const content = readText(input.content);
  const recordedBy = readText(input.recordedBy) || DEFAULT_RECORDED_BY;

  if (!SAFE_ENTITY_ID.test(decisionId)) {
    throw new ReviewResultError(400, t('reviews.errors.invalidDecision'));
  }

  if (content.length === 0) {
    throw new ReviewResultError(400, t('reviews.errors.resultRequired'));
  }

  if (content.length > MAX_RESULT_LENGTH) {
    throw new ReviewResultError(400, t('reviews.errors.resultTooLong', { max: MAX_RESULT_LENGTH }));
  }

  if (recordedBy.length > MAX_RECORDED_BY_LENGTH) {
    throw new ReviewResultError(400, t('reviews.errors.recordedByTooLong'));
  }

  const decisions = await listDecisionRecords(atlas);

  if (!decisions.some((decision) => recordEntityId(decision) === decisionId)) {
    throw new ReviewResultError(404, t('reviews.errors.decisionNotFound'));
  }

  const { records } = await atlas.memory.listRecords({ recordType: 'Evidence' });
  const takenIds = new Set(
    latestByEntityId(records as readonly StoredRecord[]).map(recordEntityId),
  );
  const baseId = `${RESULT_EVIDENCE_ID_PREFIX}${decisionId.replace(/^record\.decision\./, '')}`;
  let evidenceId = baseId;

  for (let suffix = 2; takenIds.has(evidenceId); suffix += 1) {
    evidenceId = `${baseId}-${suffix}`;
  }

  await atlas.org.storeEvidence(evidenceId, {
    content,
    sourceType: 'manual',
    recordedBy,
    recordedAt: now.toISOString(),
    sourceLabel: RESULT_EVIDENCE_SOURCE_LABEL,
  });
  await atlas.org.linkEntities(decisionId, evidenceId, 'cites');

  return evidenceId;
}
