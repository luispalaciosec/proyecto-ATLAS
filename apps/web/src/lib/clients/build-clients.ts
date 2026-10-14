import type { Atlas } from '@atlas/sdk';

import type {
  ClientDecisionProduct,
  ClientDetailProduct,
  ClientEvidenceProduct,
  ClientPolicyProduct,
  ClientSummaryProduct,
  ClientsResponseProduct,
} from '../../presentation/clients.js';
import {
  latestByEntityId,
  readNumberField,
  readStringField,
  recordEntityId,
  recordText,
  type StoredRecord,
} from '../org-records/read-record.js';
import {
  buildReviewItem,
  isResultEvidence,
  listDecisionRecords,
  localToday,
} from '../reviews/build-reviews.js';

/**
 * Client pages built from public read-only calls. Decisions belong to a client when their
 * clientLegalName matches the client's legalName — the same rule the SDK uses to resolve a
 * client's decision history.
 */

export class ClientNotFoundError extends Error {
  readonly statusCode = 404;
}

function readBooleanField(text: string, name: string): boolean | undefined {
  const match = new RegExp(`"${name}":(true|false)`).exec(text);

  return match?.[1] !== undefined ? match[1] === 'true' : undefined;
}

async function listClientRecords(atlas: Atlas): Promise<readonly StoredRecord[]> {
  const { records } = await atlas.memory.listRecords({ recordType: 'Client' });

  return latestByEntityId(records as readonly StoredRecord[]);
}

function toEvidence(record: StoredRecord): ClientEvidenceProduct {
  const text = recordText(record);
  const recordedBy = readStringField(text, 'recordedBy');

  return Object.freeze({
    id: recordEntityId(record),
    content: readStringField(text, 'content') ?? '',
    ...(recordedBy !== undefined ? { recordedBy } : {}),
    isResult: isResultEvidence(record),
  });
}

/** Every decision of the workspace with its review status, grouped by client legal name. */
async function decisionsByClient(
  atlas: Atlas,
  today: number,
): Promise<Map<string, ClientDecisionProduct[]>> {
  const byClient = new Map<string, ClientDecisionProduct[]>();

  for (const decision of await listDecisionRecords(atlas)) {
    const { item, evidence } = await buildReviewItem(atlas, decision, today);
    const notes = readStringField(recordText(decision), 'notes');
    const entry: ClientDecisionProduct = Object.freeze({
      ...item,
      ...(notes !== undefined ? { notes } : {}),
      evidence: Object.freeze(evidence.map(toEvidence)),
    });
    const list = byClient.get(item.clientLegalName) ?? [];

    list.push(entry);
    byClient.set(item.clientLegalName, list);
  }

  for (const list of byClient.values()) {
    list.sort((a, b) => b.decidedAt.localeCompare(a.decidedAt));
  }

  return byClient;
}

function summarize(
  client: StoredRecord,
  decisions: readonly ClientDecisionProduct[],
): ClientSummaryProduct {
  const text = recordText(client);
  const segment = readStringField(text, 'segment');
  const renewalActive = readBooleanField(text, 'renewalActive');
  const lastDecisionAt = decisions[0]?.decidedAt;

  return Object.freeze({
    id: recordEntityId(client),
    legalName: readStringField(text, 'legalName') ?? recordEntityId(client),
    ...(segment !== undefined ? { segment } : {}),
    ...(renewalActive !== undefined ? { renewalActive } : {}),
    decisions: decisions.length,
    pendingReviews: decisions.filter(
      (decision) => decision.status === 'overdue' || decision.status === 'due_soon',
    ).length,
    ...(lastDecisionAt !== undefined ? { lastDecisionAt } : {}),
  });
}

export async function buildClients(
  atlas: Atlas,
  workspace: string,
  now: Date,
): Promise<ClientsResponseProduct> {
  const decisions = await decisionsByClient(atlas, localToday(now));
  const clients = (await listClientRecords(atlas)).map((client) => {
    const legalName = readStringField(recordText(client), 'legalName') ?? '';
    return summarize(client, decisions.get(legalName) ?? []);
  });

  clients.sort(
    (a, b) =>
      b.pendingReviews - a.pendingReviews ||
      (b.lastDecisionAt ?? '').localeCompare(a.lastDecisionAt ?? '') ||
      a.legalName.localeCompare(b.legalName),
  );

  return Object.freeze({ workspace, clients: Object.freeze(clients) });
}

async function clientPolicies(
  atlas: Atlas,
  clientId: string,
): Promise<readonly ClientPolicyProduct[]> {
  const policies: ClientPolicyProduct[] = [];
  const related = (await atlas.org.getRelated(clientId, 'reference')) as readonly StoredRecord[];

  for (const policy of related.filter((record) => record.type === 'DiscountPolicy')) {
    const policyId = recordEntityId(policy);
    const text = recordText(policy);
    const rules = (await atlas.org.getRelated(policyId, 'dependency')) as readonly StoredRecord[];
    const limit = readNumberField(text, 'autonomousMaxPercent');

    policies.push(
      Object.freeze({
        id: policyId,
        policyCode: readStringField(text, 'policyCode') ?? policyId,
        ...(limit !== undefined ? { autonomousMaxPercent: limit } : {}),
        approverRoles: Object.freeze(
          rules
            .filter((rule) => rule.type === 'ApprovalRule')
            .map(
              (rule) => readStringField(recordText(rule), 'approverRole') ?? recordEntityId(rule),
            ),
        ),
      }),
    );
  }

  return Object.freeze(policies);
}

export async function buildClientDetail(
  atlas: Atlas,
  workspace: string,
  clientId: string,
  now: Date,
): Promise<ClientDetailProduct> {
  const client = (await listClientRecords(atlas)).find(
    (record) => recordEntityId(record) === clientId,
  );

  if (client === undefined) {
    throw new ClientNotFoundError(clientId);
  }

  const today = localToday(now);
  const legalName = readStringField(recordText(client), 'legalName') ?? '';
  const decisions = (await decisionsByClient(atlas, today)).get(legalName) ?? [];

  return Object.freeze({
    workspace,
    today: new Date(today).toISOString().slice(0, 10),
    client: summarize(client, decisions),
    policies: await clientPolicies(atlas, clientId),
    decisions: Object.freeze(decisions),
  });
}
