import type { ReviewItemProduct } from './reviews.js';

/** "Clientes": one page per client with its policy, decisions, evidence and results. */

export interface ClientSummaryProduct {
  readonly id: string;
  readonly legalName: string;
  readonly segment?: string;
  readonly renewalActive?: boolean;
  readonly decisions: number;
  /** Decisions whose 90-day review is overdue or due within 14 days, without a result. */
  readonly pendingReviews: number;
  readonly lastDecisionAt?: string;
}

export interface ClientsResponseProduct {
  readonly workspace: string;
  readonly clients: readonly ClientSummaryProduct[];
}

export interface ClientPolicyProduct {
  readonly id: string;
  readonly policyCode: string;
  readonly autonomousMaxPercent?: number;
  readonly approverRoles: readonly string[];
}

export interface ClientEvidenceProduct {
  readonly id: string;
  readonly content: string;
  readonly recordedBy?: string;
  readonly isResult: boolean;
}

export interface ClientDecisionProduct extends ReviewItemProduct {
  readonly notes?: string;
  readonly evidence: readonly ClientEvidenceProduct[];
}

export interface ClientDetailProduct {
  readonly workspace: string;
  readonly today: string;
  readonly client: ClientSummaryProduct;
  readonly policies: readonly ClientPolicyProduct[];
  /** Newest first. */
  readonly decisions: readonly ClientDecisionProduct[];
}
