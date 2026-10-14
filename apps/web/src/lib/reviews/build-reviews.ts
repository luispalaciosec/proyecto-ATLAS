import type { Atlas } from '@atlas/sdk';

import {
  REVIEW_DUE_SOON_DAYS,
  REVIEW_PERIOD_DAYS,
  REVIEW_STATUS_ORDER,
  RESULT_EVIDENCE_ID_PREFIX,
  RESULT_EVIDENCE_SOURCE_LABEL,
  type ReviewEvidenceProduct,
  type ReviewItemProduct,
  type ReviewStatus,
  type ReviewsResponseProduct,
} from '../../presentation/reviews.js';
import {
  latestByEntityId,
  readNumberField,
  readStringField,
  recordEntityId,
  recordText,
  type StoredRecord,
} from '../org-records/read-record.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Midnight UTC of a strict YYYY-MM-DD date, or undefined. */
function parseIsoDate(value: string): number | undefined {
  const match = ISO_DATE.exec(value.trim());

  if (match === null) {
    return undefined;
  }

  const time = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  const date = new Date(time);

  // Reject dates that roll over (2026-02-31 → March).
  return date.getUTCMonth() === Number(match[2]) - 1 && date.getUTCDate() === Number(match[3])
    ? time
    : undefined;
}

function toIsoDate(time: number): string {
  return new Date(time).toISOString().slice(0, 10);
}

/**
 * Today's date on the server's own calendar (its local time zone), as midnight UTC so it can be
 * compared with the YYYY-MM-DD decision dates. Using the UTC calendar instead shifted "today" by
 * one day in the evening for time zones behind UTC (e.g. after 19:00 in Ecuador).
 */
export function localToday(now: Date): number {
  return Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
}

export function isResultEvidence(evidence: StoredRecord): boolean {
  const text = recordText(evidence);

  return (
    recordEntityId(evidence).startsWith(RESULT_EVIDENCE_ID_PREFIX) ||
    readStringField(text, 'sourceLabel') === RESULT_EVIDENCE_SOURCE_LABEL
  );
}

function evidenceLabel(evidence: StoredRecord): string {
  const text = recordText(evidence);
  const sourceLabel = readStringField(text, 'sourceLabel');
  // The result-convention label says nothing about the result itself: show the content instead.
  const label =
    (sourceLabel !== RESULT_EVIDENCE_SOURCE_LABEL ? sourceLabel : undefined) ??
    readStringField(text, 'content') ??
    '';
  const flat = label.replace(/\s+/g, ' ').trim();

  return flat.length <= 90 ? flat : `${flat.slice(0, 89)}…`;
}

export function reviewStatus(
  hasResult: boolean,
  daysUntilReview: number | undefined,
): ReviewStatus {
  if (hasResult) {
    return 'with_result';
  }

  if (daysUntilReview === undefined) {
    return 'invalid_date';
  }

  if (daysUntilReview < 0) {
    return 'overdue';
  }

  return daysUntilReview <= REVIEW_DUE_SOON_DAYS ? 'due_soon' : 'on_track';
}

/** Review row for one decision record, plus every evidence record it cites. */
export async function buildReviewItem(
  atlas: Atlas,
  decision: StoredRecord,
  today: number,
): Promise<{ readonly item: ReviewItemProduct; readonly evidence: readonly StoredRecord[] }> {
  const decisionId = recordEntityId(decision);
  const text = recordText(decision);
  const decidedAt = readStringField(text, 'decidedAt') ?? '';
  const decidedTime = parseIsoDate(decidedAt);
  const reviewTime =
    decidedTime !== undefined ? decidedTime + REVIEW_PERIOD_DAYS * DAY_MS : undefined;
  const daysUntilReview =
    reviewTime !== undefined ? Math.round((reviewTime - today) / DAY_MS) : undefined;
  // Sequential reads: the memory engine rejects concurrent ones.
  const evidence = (
    (await atlas.org.getRelated(decisionId, 'cites')) as readonly StoredRecord[]
  ).filter((record) => record.type === 'Evidence');
  const results: ReviewEvidenceProduct[] = evidence
    .filter(isResultEvidence)
    .map((record) => ({ id: recordEntityId(record), label: evidenceLabel(record) }));
  const outcome = readStringField(text, 'outcome');
  const requestedPercent = readNumberField(text, 'requestedPercent');
  const approvedPercent = readNumberField(text, 'approvedPercent');
  const subjectType = readStringField(text, 'subjectType');
  const decidedBy = readStringField(text, 'decidedBy');

  const item: ReviewItemProduct = Object.freeze({
    decisionId,
    clientLegalName: readStringField(text, 'clientLegalName') ?? decisionId,
    ...(subjectType !== undefined ? { subjectType } : {}),
    ...(outcome === 'approved' || outcome === 'rejected' ? { outcome } : {}),
    ...(requestedPercent !== undefined ? { requestedPercent } : {}),
    ...(approvedPercent !== undefined ? { approvedPercent } : {}),
    decidedAt,
    ...(decidedBy !== undefined ? { decidedBy } : {}),
    ...(reviewTime !== undefined ? { reviewDate: toIsoDate(reviewTime) } : {}),
    ...(daysUntilReview !== undefined ? { daysUntilReview } : {}),
    status: reviewStatus(results.length > 0, daysUntilReview),
    results: Object.freeze(results),
  });

  return Object.freeze({ item, evidence });
}

export async function listDecisionRecords(atlas: Atlas): Promise<readonly StoredRecord[]> {
  const { records } = await atlas.memory.listRecords({ recordType: 'Decision' });

  return latestByEntityId(records as readonly StoredRecord[]);
}

/**
 * Lists every decision of the workspace with its review date (decidedAt + 90 days) and status.
 * Read-only: Decision records via atlas.memory.listRecords, cited evidence via atlas.org.getRelated.
 */
export async function buildReviews(
  atlas: Atlas,
  workspace: string,
  now: Date,
): Promise<ReviewsResponseProduct> {
  const today = localToday(now);
  const items: ReviewItemProduct[] = [];

  for (const decision of await listDecisionRecords(atlas)) {
    items.push((await buildReviewItem(atlas, decision, today)).item);
  }

  items.sort(
    (a, b) =>
      REVIEW_STATUS_ORDER.indexOf(a.status) - REVIEW_STATUS_ORDER.indexOf(b.status) ||
      (a.reviewDate ?? '').localeCompare(b.reviewDate ?? '') ||
      a.decisionId.localeCompare(b.decisionId),
  );

  const counts = Object.fromEntries(REVIEW_STATUS_ORDER.map((status) => [status, 0])) as Record<
    ReviewStatus,
    number
  >;

  for (const item of items) {
    counts[item.status] += 1;
  }

  return Object.freeze({
    workspace,
    today: toIsoDate(today),
    items: Object.freeze(items),
    counts: Object.freeze(counts),
  });
}
