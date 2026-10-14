import type { Atlas, LlmMessage } from '@atlas/sdk';

import { t } from '../../i18n/index.js';
import type {
  ChatSourceKind,
  ChatSourceProduct,
  ChatSourcesProduct,
} from '../../presentation/chat-sources.js';

/**
 * Builds the "Fuentes" of one chat turn from data the web already has:
 * - the turn's tool calls and tool results in session.history;
 * - the automatic context snippets (payload.retrieval.prior_goals).
 *
 * org_* tools return prose without record ids, so their sources are RECONSTRUCTED after the
 * turn by reading the same records with the same arguments (public atlas.org API, read-only).
 * Everything here is best effort: a failure drops that source, never the chat answer.
 */

interface StoredRecord {
  readonly id: string;
  readonly type: string;
  readonly content: unknown;
  readonly metadata: Readonly<Record<string, unknown>>;
}

/** Label written in front of every uploaded fragment (see knowledge-upload/chunk-label.ts). */
const DOCUMENT_LABEL = /^\[Documento: (.+?) · fragmento (\d+)\/(\d+)\]/;
/** Org records are stored as JSON starting with entityId and recordType (SDK serialization). */
const ORG_RECORD_HEADER = /^\{"entityId":"((?:[^"\\]|\\.)*)","recordType":"(\w+)"/;
const UNLABELED_MATCH_CHARS = 200;

const KIND_BY_RECORD_TYPE: Readonly<Record<string, ChatSourceKind>> = Object.freeze({
  DiscountPolicy: 'policy',
  WarrantyPolicy: 'policy',
  ApprovalRule: 'rule',
  Client: 'client',
  Decision: 'decision',
  Evidence: 'evidence',
});

function recordText(record: StoredRecord): string {
  if (typeof record.content === 'string') {
    return record.content;
  }

  const text = (record.content as { text?: unknown } | null)?.text;

  return typeof text === 'string' ? text : JSON.stringify(record.content ?? '');
}

function recordEntityId(record: StoredRecord): string {
  const value = record.metadata.entityId;

  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : record.id;
}

/** Reads a string field from (possibly truncated) serialized JSON. */
function readStringField(text: string, name: string): string | undefined {
  const match = new RegExp(`"${name}":"((?:[^"\\\\]|\\\\.)*)"`).exec(text);

  if (match?.[1] === undefined) {
    return undefined;
  }

  try {
    return JSON.parse(`"${match[1]}"`) as string;
  } catch {
    return match[1];
  }
}

function readNumberField(text: string, name: string): number | undefined {
  const match = new RegExp(`"${name}":(-?\\d+(?:\\.\\d+)?)`).exec(text);

  return match?.[1] !== undefined ? Number.parseFloat(match[1]) : undefined;
}

function shorten(text: string, max = 60): string {
  const trimmed = text.replace(/\s+/g, ' ').trim();

  return trimmed.length <= max ? trimmed : `${trimmed.slice(0, max - 1)}…`;
}

function describeOrgRecord(
  kind: ChatSourceKind,
  entityId: string,
  text: string,
  written = false,
): ChatSourceProduct {
  const base = { kind, id: entityId, ...(written ? { written: true } : {}) };

  switch (kind) {
    case 'policy': {
      const limit = readNumberField(text, 'autonomousMaxPercent');
      return {
        ...base,
        label: readStringField(text, 'policyCode') ?? entityId,
        ...(limit !== undefined ? { detail: t('sources.policyLimit', { percent: limit }) } : {}),
      };
    }
    case 'rule':
      return { ...base, label: readStringField(text, 'approverRole') ?? entityId };
    case 'client': {
      const segment = readStringField(text, 'segment');
      return {
        ...base,
        label: readStringField(text, 'legalName') ?? entityId,
        ...(segment !== undefined ? { detail: segment } : {}),
      };
    }
    case 'decision': {
      const date = readStringField(text, 'decidedAt') ?? '';
      const approved = readStringField(text, 'outcome') === 'approved';
      const percent = approved
        ? (readNumberField(text, 'approvedPercent') ?? readNumberField(text, 'requestedPercent'))
        : readNumberField(text, 'requestedPercent');
      return {
        ...base,
        label: readStringField(text, 'clientLegalName') ?? entityId,
        detail: t(approved ? 'sources.decisionApproved' : 'sources.decisionRejected', {
          date,
          percent: percent ?? '?',
        }),
      };
    }
    case 'evidence':
    default: {
      const content = readStringField(text, 'content');
      return {
        ...base,
        label:
          readStringField(text, 'sourceLabel') ??
          (content !== undefined ? shorten(content) : entityId),
      };
    }
  }
}

function documentSource(fileName: string, index: number, total: number): ChatSourceProduct {
  return {
    kind: 'document',
    id: `${fileName}#${index}`,
    label: fileName,
    detail: t('sources.fragment', { index, total }),
  };
}

/** A labeled fragment or a serialized org record; undefined for anything else. */
function sourceFromText(text: string): ChatSourceProduct | undefined {
  const trimmed = text.trim();
  const label = DOCUMENT_LABEL.exec(trimmed);

  if (label?.[1] !== undefined) {
    return documentSource(label[1], Number(label[2]), Number(label[3]));
  }

  const header = ORG_RECORD_HEADER.exec(trimmed);
  const kind = header?.[2] !== undefined ? KIND_BY_RECORD_TYPE[header[2]] : undefined;

  if (header?.[1] === undefined || kind === undefined) {
    return undefined; // Relationship, Version, KnowledgeObject… are not shown.
  }

  return describeOrgRecord(kind, readStringField(trimmed, 'entityId') ?? header[1], trimmed);
}

function sourceFromRecord(record: StoredRecord): ChatSourceProduct | undefined {
  const text = recordText(record);
  const fromText = sourceFromText(text);

  if (fromText !== undefined) {
    return fromText;
  }

  const fileName = record.metadata.fileName;

  if (record.type === 'document' && typeof fileName === 'string') {
    const index = typeof record.metadata.chunkIndex === 'number' ? record.metadata.chunkIndex : 0;
    const total = typeof record.metadata.totalChunks === 'number' ? record.metadata.totalChunks : 1;
    return documentSource(fileName, index + 1, total);
  }

  const kind = KIND_BY_RECORD_TYPE[record.type];

  return kind !== undefined ? describeOrgRecord(kind, recordEntityId(record), text) : undefined;
}

class SourceList {
  readonly #items = new Map<string, ChatSourceProduct>();

  add(source: ChatSourceProduct | undefined): void {
    if (source === undefined) {
      return;
    }

    const key = `${source.kind}:${source.id}`;
    const existing = this.#items.get(key);

    if (existing === undefined || (source.written === true && existing.written !== true)) {
      this.#items.set(key, source);
    }
  }

  has(source: ChatSourceProduct): boolean {
    return this.#items.has(`${source.kind}:${source.id}`);
  }

  toArray(): readonly ChatSourceProduct[] {
    return Object.freeze([...this.#items.values()]);
  }
}

function argString(args: Readonly<Record<string, unknown>>, name: string): string | undefined {
  const value = args[name];

  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

export class ChatSourcesBuilder {
  readonly #atlas: Atlas;
  #documents: readonly StoredRecord[] | undefined;

  constructor(atlas: Atlas) {
    this.#atlas = atlas;
  }

  async #documentRecords(): Promise<readonly StoredRecord[]> {
    if (this.#documents === undefined) {
      const { records } = await this.#atlas.memory.listRecords({ recordType: 'document' });
      this.#documents = records as readonly StoredRecord[];
    }

    return this.#documents;
  }

  /** Fragments uploaded before chunk labels existed: match the snippet back to its record. */
  async #unlabeledDocument(snippet: string): Promise<ChatSourceProduct | undefined> {
    const probe = snippet.replace(/…$/, '').trim().slice(0, UNLABELED_MATCH_CHARS);

    if (probe.length < 20 || probe.startsWith('{')) {
      return undefined;
    }

    const record = (await this.#documentRecords()).find((candidate) =>
      recordText(candidate).trim().startsWith(probe),
    );

    return record !== undefined ? sourceFromRecord(record) : undefined;
  }

  async #addClientGraph(list: SourceList, clientLegalName: string): Promise<void> {
    const client = (await this.#atlas.org.resolveEntity('Client', {
      legalName: clientLegalName,
    })) as StoredRecord | undefined;

    if (client === undefined) {
      return;
    }

    list.add(sourceFromRecord(client));

    const policies = (await this.#atlas.org.getRelated(
      recordEntityId(client),
      'reference',
    )) as readonly StoredRecord[];

    for (const policy of policies.filter((record) => record.type === 'DiscountPolicy')) {
      list.add(sourceFromRecord(policy));

      const rules = (await this.#atlas.org.getRelated(
        recordEntityId(policy),
        'dependency',
      )) as readonly StoredRecord[];

      for (const rule of rules.filter((record) => record.type === 'ApprovalRule')) {
        list.add(sourceFromRecord(rule));
      }
    }
  }

  async #addDecisions(
    list: SourceList,
    clientLegalName: string,
    subjectType: string | undefined,
    includeHistory: boolean,
  ): Promise<void> {
    const resolved = includeHistory
      ? await this.#atlas.org.resolveDecisionHistoryWithEvidence(clientLegalName, subjectType)
      : [await this.#atlas.org.resolveDecisionWithEvidence(clientLegalName, subjectType)];

    for (const entry of resolved) {
      if (entry === undefined) {
        continue;
      }

      list.add(sourceFromRecord(entry.decision as StoredRecord));

      for (const evidence of entry.evidence as readonly StoredRecord[]) {
        list.add(sourceFromRecord(evidence));
      }
    }
  }

  async #addToolCall(
    list: SourceList,
    name: string,
    args: Readonly<Record<string, unknown>>,
    result: string | undefined,
  ): Promise<void> {
    const clientLegalName = argString(args, 'clientLegalName');

    switch (name) {
      case 'memory_search': {
        const parsed = JSON.parse(result ?? '{}') as { records?: readonly StoredRecord[] };

        for (const record of parsed.records ?? []) {
          const fromText = sourceFromText(String(record.content ?? ''));
          list.add(
            fromText ??
              (record.type === 'document'
                ? (await this.#documentRecords())
                    .filter((candidate) => candidate.id === record.id)
                    .map(sourceFromRecord)[0]
                : undefined),
          );
        }
        return;
      }
      case 'org_evaluate_discount':
      case 'org_execute_record_approved_discount':
        if (clientLegalName !== undefined) {
          await this.#addClientGraph(list, clientLegalName);
        }
        return;
      case 'org_resolve_decision':
        if (clientLegalName !== undefined) {
          const client = await this.#atlas.org.resolveEntity('Client', {
            legalName: clientLegalName,
          });
          list.add(client !== undefined ? sourceFromRecord(client as StoredRecord) : undefined);
          await this.#addDecisions(
            list,
            clientLegalName,
            argString(args, 'subjectType'),
            args.includeHistory === true,
          );
        }
        return;
      case 'org_resolve_policy': {
        const policyCode = argString(args, 'policyCode');
        const policy =
          policyCode !== undefined
            ? await this.#atlas.org.resolveEntity('WarrantyPolicy', { policyCode })
            : undefined;
        list.add(policy !== undefined ? sourceFromRecord(policy as StoredRecord) : undefined);
        return;
      }
      case 'org_upsert_entity': {
        const entityId = argString(args, 'entityId');
        const recordType = argString(args, 'recordType');
        const kind = recordType !== undefined ? KIND_BY_RECORD_TYPE[recordType] : undefined;

        if (entityId !== undefined && kind !== undefined) {
          list.add(describeOrgRecord(kind, entityId, JSON.stringify(args.content ?? {}), true));
        }
        return;
      }
      case 'org_record_evidence':
      case 'org_record_decision': {
        const entityId = argString(args, 'entityId');
        const payload =
          name === 'org_record_evidence'
            ? { content: args.content, sourceLabel: args.sourceLabel }
            : (args.content ?? {});

        if (entityId !== undefined) {
          list.add(
            describeOrgRecord(
              name === 'org_record_evidence' ? 'evidence' : 'decision',
              entityId,
              JSON.stringify(payload),
              true,
            ),
          );
        }
        return;
      }
      default:
        return;
    }
  }

  /**
   * @param turnMessages session.history from the start of the turn (user goal, tool calls,
   *   tool results, final answer).
   * @param contextSnippets payload.retrieval.prior_goals of the turn.
   */
  async build(
    turnMessages: readonly LlmMessage[],
    contextSnippets: readonly string[],
  ): Promise<ChatSourcesProduct> {
    const tools = new SourceList();
    const results = new Map<string, string>();

    for (const message of turnMessages) {
      if (message.role === 'tool' && message.toolCallId !== undefined) {
        results.set(message.toolCallId, message.content);
      }
    }

    for (const message of turnMessages) {
      for (const call of message.role === 'assistant' ? (message.toolCalls ?? []) : []) {
        try {
          await this.#addToolCall(tools, call.name, call.arguments, results.get(call.id));
        } catch {
          // Best effort: a source we cannot rebuild is left out.
        }
      }
    }

    const context = new SourceList();

    for (const snippet of contextSnippets) {
      try {
        const source = sourceFromText(snippet) ?? (await this.#unlabeledDocument(snippet));

        if (source !== undefined && !tools.has(source)) {
          context.add(source);
        }
      } catch {
        // Best effort.
      }
    }

    return Object.freeze({ tools: tools.toArray(), context: context.toArray() });
  }
}
