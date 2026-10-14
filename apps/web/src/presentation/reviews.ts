/**
 * "Revisiones": each decision is reviewed REVIEW_PERIOD_DAYS after it was taken.
 *
 * "Result recorded" is a web-side CONVENTION (the SDK has no such concept): the decision
 * cites an evidence record whose id starts with RESULT_EVIDENCE_ID_PREFIX or whose
 * sourceLabel is RESULT_EVIDENCE_SOURCE_LABEL. It is fragile: an evidence named differently
 * (for example, created from the chat) is not recognized, and the chat tools cannot attach
 * a result to an existing decision (org_link_entities does not support "cites").
 */

export const REVIEW_PERIOD_DAYS = 90;
export const REVIEW_DUE_SOON_DAYS = 14;
export const RESULT_EVIDENCE_ID_PREFIX = 'record.evidence.resultado-';
export const RESULT_EVIDENCE_SOURCE_LABEL = 'resultado-90-dias';

export type ReviewStatus = 'overdue' | 'due_soon' | 'on_track' | 'with_result' | 'invalid_date';

export const REVIEW_STATUS_ORDER: readonly ReviewStatus[] = Object.freeze([
  'overdue',
  'due_soon',
  'on_track',
  'invalid_date',
  'with_result',
]);

export interface ReviewEvidenceProduct {
  readonly id: string;
  readonly label: string;
}

export interface ReviewItemProduct {
  readonly decisionId: string;
  readonly clientLegalName: string;
  readonly subjectType?: string;
  readonly outcome?: 'approved' | 'rejected';
  readonly requestedPercent?: number;
  readonly approvedPercent?: number;
  readonly decidedAt: string;
  readonly decidedBy?: string;
  /** YYYY-MM-DD; absent when decidedAt is not a valid date. */
  readonly reviewDate?: string;
  /** Days from today to the review date (negative = overdue). */
  readonly daysUntilReview?: number;
  readonly status: ReviewStatus;
  readonly results: readonly ReviewEvidenceProduct[];
}

export interface ReviewsResponseProduct {
  readonly workspace: string;
  /** The date the statuses were computed for (YYYY-MM-DD, server's local calendar). */
  readonly today: string;
  readonly items: readonly ReviewItemProduct[];
  readonly counts: Readonly<Record<ReviewStatus, number>>;
}
