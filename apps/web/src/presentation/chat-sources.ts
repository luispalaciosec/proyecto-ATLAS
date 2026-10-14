/**
 * Sources shown under an assistant answer ("Fuentes").
 * - `tools`: what the turn's tools read or wrote (memory_search results, org_* reads/writes).
 * - `context`: what the automatic context block OFFERED the model. It is not possible to
 *   know which of these the model actually used, so the UI calls them "available".
 */

export type ChatSourceKind = 'document' | 'policy' | 'rule' | 'client' | 'decision' | 'evidence';

export interface ChatSourceProduct {
  readonly kind: ChatSourceKind;
  /** Stable identifier: the org entityId, or "<file>#<fragment>" for documents. */
  readonly id: string;
  /** Human-readable name (file name, client legal name, policy code…). */
  readonly label: string;
  /** Short extra detail ("fragmento 2/3", "2026-07-02 · aprobada 7%"…). */
  readonly detail?: string;
  /** True when the turn wrote this record (org_upsert_entity, org_record_*). */
  readonly written?: boolean;
}

export interface ChatSourcesProduct {
  readonly tools: readonly ChatSourceProduct[];
  readonly context: readonly ChatSourceProduct[];
}

export function hasChatSources(sources: ChatSourcesProduct | undefined): boolean {
  return sources !== undefined && (sources.tools.length > 0 || sources.context.length > 0);
}
