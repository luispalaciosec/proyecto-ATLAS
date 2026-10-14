import { existsSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  AtlasService,
  combineBrandContextPrompt,
  createChatSession,
  listWorkspaces,
  loadOrCreateBrandProfile,
  loadRecentFeedbackContext,
  renderProfileAsContext,
  resolveWorkspacePaths,
  type ChatSessionState,
  type WorkspaceProfile,
  type WorkspacePaths,
} from '@atlas/cli';

import { t } from './i18n/index.js';
import { ChatSourcesBuilder } from './lib/chat-sources/build-chat-sources.js';
import { buildReviews } from './lib/reviews/build-reviews.js';
import { buildClientDetail, buildClients } from './lib/clients/build-clients.js';
import {
  buildDecisionsCsv,
  decisionsCsvFileName,
} from './lib/decisions-export/build-decisions-csv.js';
import type { ClientDetailProduct, ClientsResponseProduct } from './presentation/clients.js';
import { recordReviewResult, type ReviewResultInput } from './lib/reviews/record-review-result.js';
import type { ReviewsResponseProduct } from './presentation/reviews.js';
import type { ChatSourcesProduct } from './presentation/chat-sources.js';
import {
  mapSessionHistoryToProduct,
  type HistoryResponseProduct,
} from './presentation/map-history.js';
import {
  mapKnowledgeSearchToProduct,
  type KnowledgeSearchResponseProduct,
} from './presentation/map-knowledge.js';
import type { KnowledgeUploadResponseProduct } from './presentation/map-knowledge-upload.js';
import {
  mapKnowledgeDocumentsToProduct,
  type KnowledgeDocumentsResponseProduct,
} from './presentation/map-knowledge-documents.js';
import {
  mapKnowledgeFoldersToProduct,
  type KnowledgeFoldersResponseProduct,
} from './presentation/map-knowledge-folders.js';
import { resolveKnowledgeFolder } from './lib/knowledge-upload/folder.js';
import {
  createStoredKnowledgeFolder,
  listStoredKnowledgeFolders,
  mergeKnowledgeFolderLists,
  registerKnowledgeFolderIfMissing,
} from './lib/knowledge-upload/knowledge-folders-store.js';
import { labelKnowledgeChunk } from './lib/knowledge-upload/chunk-label.js';
import { chunkText } from './lib/knowledge-upload/chunk-text.js';
import { chunkExcelWorkbook } from './lib/knowledge-upload/chunk-excel.js';
import {
  EMPTY_EXTRACTION_MESSAGE,
  formatUnsupportedExtensionMessage,
  resolveSupportedExtension,
} from './lib/knowledge-upload/constants.js';
import { extractExcelWorkbook, isExcelExtension } from './lib/knowledge-upload/extract-excel.js';
import { assertExtractedText, extractTextFromBuffer } from './lib/knowledge-upload/extract-text.js';
import { KnowledgeUploadError } from './lib/knowledge-upload/upload-errors.js';
import {
  prepareIngestedDocumentKnowledge,
  storeIngestedDocumentChunk,
  storeIngestedDocumentKnowledgeObject,
  type AtlasLlmOptions,
} from '@atlas/sdk';
import {
  mapActivityEventsToProduct,
  type ActivityItemType,
  type ActivityResponseProduct,
  type RawActivityEvent,
} from './presentation/map-activity.js';
import {
  createInitialConversationMetadata,
  readPersistedConversation,
  writePersistedConversation,
} from './lib/web-persistence/conversation-store.js';
import {
  readPersistedActivity,
  writePersistedActivity,
} from './lib/web-persistence/activity-store.js';
import { deriveGovernanceActivityEvents } from './lib/web-persistence/governance-activity.js';
import type { UiHistoryMessage } from './lib/web-persistence/types.js';
import {
  resolveConversationFilePath,
  resolveWebWorkspacesRoot,
} from './lib/web-persistence/workspace-storage-paths.js';
import {
  BrandDuplicateError,
  BrandReservedError,
  BrandValidationError,
} from './presentation/brand-errors.js';
import {
  mapBrandsToProduct,
  mapCreateBrandResponse,
  type BrandsResponseProduct,
  type CreateBrandResponseProduct,
  type RawBrandProfile,
  type RawBrandRecord,
} from './presentation/map-brand.js';

interface ChatActivityPayload {
  readonly mode?: 'llm' | 'deterministic';
  readonly success?: boolean;
  readonly goal?: string;
  readonly llm_turns?: number;
  readonly retrieval?: {
    readonly selected?: number;
    readonly total_candidates?: number;
  };
}

interface CorrectionActivityOutcome {
  readonly status: string;
  readonly recordId?: string;
}

export type { UiHistoryMessage };

const MAX_BRAND_NAME_LENGTH = 120;

function createChatSessionId(): string {
  return `chat.${Date.now()}.${Math.random().toString(36).slice(2, 10)}`;
}

export class SessionStore {
  readonly #llmOptionsResolver: (() => AtlasLlmOptions | undefined) | undefined;
  #atlasService: AtlasService;
  readonly #sessions = new Map<string, ChatSessionState>();
  readonly #deterministicHistory = new Map<string, UiHistoryMessage[]>();
  readonly #activityLog = new Map<string, RawActivityEvent[]>();
  readonly #historyTimestamps = new Map<string, Map<number, string>>();
  /** Sources of each assistant answer, keyed by its index in session.history. */
  readonly #historySources = new Map<string, Map<number, ChatSourcesProduct>>();
  readonly #conversationMeta = new Map<
    string,
    { readonly conversationId: string; readonly createdAt: string }
  >();
  readonly #bootstrappedWorkspaces = new Set<string>();

  /**
   * `resolveLlmOptions` supplies LLM options saved from the web page; returning
   * undefined keeps AtlasService's ATLAS_LLM_* env behavior.
   */
  constructor(options: { readonly resolveLlmOptions?: () => AtlasLlmOptions | undefined } = {}) {
    this.#llmOptionsResolver = options.resolveLlmOptions;
    this.#atlasService = this.#createAtlasService();
  }

  #createAtlasService(): AtlasService {
    return new AtlasService(
      this.#llmOptionsResolver !== undefined ? { resolveLlmOptions: this.#llmOptionsResolver } : {},
    );
  }

  #createActivityId(): string {
    return `activity.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
  }

  #appendActivity(workspaceKey: string | undefined, event: RawActivityEvent): void {
    const key = workspaceKey?.trim() || 'default';
    const existing = this.#activityLog.get(key) ?? [];
    const merged = [event, ...existing.filter((entry) => entry.id !== event.id)].slice(0, 200);
    this.#activityLog.set(key, merged);
    writePersistedActivity(key, merged);
  }

  #bootstrapWorkspace(workspaceKey: string | undefined): void {
    const key = workspaceKey?.trim() || 'default';

    if (this.#bootstrappedWorkspaces.has(key)) {
      return;
    }

    const persistedConversation = readPersistedConversation(key);

    if (persistedConversation !== undefined) {
      this.#conversationMeta.set(key, {
        conversationId: persistedConversation.conversationId,
        createdAt: persistedConversation.createdAt,
      });

      if (persistedConversation.deterministicHistory.length > 0) {
        this.#deterministicHistory.set(
          key,
          persistedConversation.deterministicHistory.map((message) =>
            Object.freeze({
              role: message.role,
              content: message.content,
            }),
          ),
        );
      }
    } else {
      this.#conversationMeta.set(key, createInitialConversationMetadata(key));
    }

    const persistedActivity = readPersistedActivity(key);
    this.#activityLog.set(key, [...persistedActivity]);

    this.#bootstrappedWorkspaces.add(key);
  }

  #applyPersistedConversation(
    session: ChatSessionState,
    persisted: NonNullable<ReturnType<typeof readPersistedConversation>>,
  ): void {
    session.turnCount = persisted.turnCount;
    session.history.splice(0, session.history.length, ...persisted.history);
    session.turnBoundaries.splice(0, session.turnBoundaries.length, ...persisted.turnBoundaries);
    session.lastTurn = persisted.lastTurn;
    session.lastMemorySessionId = persisted.lastMemorySessionId;

    const stamps = new Map<number, string>();

    for (const [index, message] of persisted.deterministicHistory.entries()) {
      stamps.set(index, message.createdAt);
    }

    for (let index = 0; index < persisted.history.length; index += 1) {
      const message = persisted.history[index];

      if (message === undefined || (message.role !== 'user' && message.role !== 'assistant')) {
        continue;
      }

      const persistedMessage = persisted.deterministicHistory.find(
        (entry) => entry.role === message.role && entry.content.trim() === message.content.trim(),
      );

      if (persistedMessage !== undefined) {
        stamps.set(index, persistedMessage.createdAt);
      }
    }

    this.#historyTimestamps.set(persisted.workspace, stamps);

    const sources = new Map<number, ChatSourcesProduct>();

    for (const [index, value] of Object.entries(persisted.sourcesByIndex ?? {})) {
      if (Array.isArray(value?.tools) && Array.isArray(value?.context)) {
        sources.set(Number(index), value);
      }
    }

    this.#historySources.set(persisted.workspace, sources);
  }

  /**
   * Starts a new, empty conversation for the workspace. The current conversation file is
   * ARCHIVED next to it (conversation.archive-<timestamp>.json), never deleted. Knowledge,
   * organizational records and the activity log are not touched.
   */
  startNewConversation(workspaceKey: string | undefined): {
    readonly conversationId: string;
    readonly archivedAs?: string;
  } {
    const key = workspaceKey?.trim() || 'default';
    this.#bootstrapWorkspace(key);

    const filePath = resolveConversationFilePath(key);
    let archivedAs: string | undefined;

    if (existsSync(filePath)) {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      archivedAs = `conversation.archive-${stamp}.json`;
      renameSync(filePath, join(filePath, '..', archivedAs));
    }

    this.#sessions.delete(key);
    this.#deterministicHistory.delete(key);
    this.#historyTimestamps.delete(key);
    this.#historySources.delete(key);

    const meta = createInitialConversationMetadata(key);
    this.#conversationMeta.set(key, meta);

    return Object.freeze({
      conversationId: meta.conversationId,
      ...(archivedAs !== undefined ? { archivedAs } : {}),
    });
  }

  /** CSV of every decision with review status and cited evidence (read-only). */
  async exportDecisionsCsv(
    workspaceKey: string | undefined,
    now: Date,
  ): Promise<{ readonly fileName: string; readonly csv: string }> {
    const key = workspaceKey?.trim() || 'default';
    const session = await this.getOrCreate(key);

    return {
      fileName: decisionsCsvFileName(key, now),
      csv: await buildDecisionsCsv(session.client, now),
    };
  }

  /** Clients of the workspace with decision counts and pending reviews (read-only). */
  async listClients(workspaceKey: string | undefined, now: Date): Promise<ClientsResponseProduct> {
    const key = workspaceKey?.trim() || 'default';
    const session = await this.getOrCreate(key);

    return buildClients(session.client, key, now);
  }

  /** One client's policy, decisions, evidence and results (read-only). */
  async getClientDetail(
    workspaceKey: string | undefined,
    clientId: string,
    now: Date,
  ): Promise<ClientDetailProduct> {
    const key = workspaceKey?.trim() || 'default';
    const session = await this.getOrCreate(key);

    return buildClientDetail(session.client, key, clientId, now);
  }

  /** Records a decision's 90-day result and returns the refreshed review list. */
  async recordReviewResult(
    workspaceKey: string | undefined,
    input: ReviewResultInput,
    now: Date,
  ): Promise<{ readonly evidenceId: string; readonly reviews: ReviewsResponseProduct }> {
    const key = workspaceKey?.trim() || 'default';
    const session = await this.getOrCreate(key);
    const evidenceId = await recordReviewResult(session.client, input, now);

    return { evidenceId, reviews: await buildReviews(session.client, key, now) };
  }

  /** Decisions of the workspace with their 90-day review status (read-only). */
  async listReviews(workspaceKey: string | undefined, now: Date): Promise<ReviewsResponseProduct> {
    const key = workspaceKey?.trim() || 'default';
    const session = await this.getOrCreate(key);

    return buildReviews(session.client, key, now);
  }

  /**
   * Builds and remembers the sources of the turn that just ran (LLM mode only). Never throws:
   * the answer must not fail because its sources could not be rebuilt.
   */
  async recordTurnSources(
    workspaceKey: string | undefined,
    session: ChatSessionState,
    contextSnippets: readonly string[],
  ): Promise<ChatSourcesProduct | undefined> {
    const key = workspaceKey?.trim() || 'default';
    const turnStart = session.turnBoundaries[session.turnBoundaries.length - 1] ?? 0;
    let answerIndex = -1;

    for (let index = session.history.length - 1; index >= turnStart; index -= 1) {
      const message = session.history[index];

      if (message?.role === 'assistant' && message.content.trim().length > 0) {
        answerIndex = index;
        break;
      }
    }

    if (answerIndex < 0) {
      return undefined;
    }

    try {
      const sources = await new ChatSourcesBuilder(session.client).build(
        session.history.slice(turnStart),
        contextSnippets,
      );
      const byIndex = this.#historySources.get(key) ?? new Map<number, ChatSourcesProduct>();

      byIndex.set(answerIndex, sources);
      this.#historySources.set(key, byIndex);

      return sources;
    } catch {
      return undefined;
    }
  }

  persistSession(workspaceKey: string | undefined, session: ChatSessionState): void {
    const key = workspaceKey?.trim() || 'default';
    this.#bootstrapWorkspace(key);

    const meta = this.#conversationMeta.get(key) ?? createInitialConversationMetadata(key);
    this.#conversationMeta.set(key, meta);

    const stamps = this.#historyTimestamps.get(key) ?? new Map<number, string>();
    const now = new Date().toISOString();

    for (let index = 0; index < session.history.length; index += 1) {
      if (!stamps.has(index)) {
        stamps.set(index, now);
      }
    }

    this.#historyTimestamps.set(key, stamps);

    writePersistedConversation({
      workspaceKey: key,
      brand: key === 'default' ? undefined : key,
      conversationId: meta.conversationId,
      createdAt: meta.createdAt,
      sessionId: session.sessionId,
      turnCount: session.turnCount,
      ...(session.lastMemorySessionId !== undefined
        ? { lastMemorySessionId: session.lastMemorySessionId }
        : {}),
      history: session.history,
      turnBoundaries: session.turnBoundaries,
      ...(session.lastTurn !== undefined ? { lastTurn: session.lastTurn } : {}),
      deterministicHistory: this.#deterministicHistory.get(key) ?? [],
      historyTimestamps: stamps,
      historySources: this.#historySources.get(key) ?? new Map<number, ChatSourcesProduct>(),
    });
  }

  #persistDeterministicConversation(workspaceKey: string | undefined): void {
    const key = workspaceKey?.trim() || 'default';
    const session = this.#sessions.get(key);

    if (session === undefined) {
      const meta = this.#conversationMeta.get(key) ?? createInitialConversationMetadata(key);
      writePersistedConversation({
        workspaceKey: key,
        brand: key === 'default' ? undefined : key,
        conversationId: meta.conversationId,
        createdAt: meta.createdAt,
        sessionId: createChatSessionId(),
        turnCount: 0,
        history: Object.freeze([]),
        turnBoundaries: Object.freeze([]),
        deterministicHistory: this.#deterministicHistory.get(key) ?? [],
        historyTimestamps: new Map<number, string>(),
      });
      return;
    }

    this.persistSession(workspaceKey, session);
  }

  async #mergeGovernanceActivity(workspaceKey: string | undefined): Promise<void> {
    const key = workspaceKey?.trim() || 'default';
    const session = await this.getOrCreate(workspaceKey);
    const derived = await deriveGovernanceActivityEvents(session.client, key);
    const existing = this.#activityLog.get(key) ?? [];
    const merged = [...derived, ...existing];
    const byId = new Map<string, RawActivityEvent>();

    for (const event of merged) {
      byId.set(event.id, event);
    }

    this.#activityLog.set(
      key,
      [...byId.values()].sort(
        (left, right) => Date.parse(right.occurredAt) - Date.parse(left.occurredAt),
      ),
    );
  }

  recordConversationActivity(workspaceKey: string | undefined, payload: ChatActivityPayload): void {
    const workspace = workspaceKey?.trim() || 'default';
    const success = payload.success !== false;
    const status: RawActivityEvent['status'] = success ? 'success' : 'warning';

    this.#appendActivity(workspaceKey, {
      id: this.#createActivityId(),
      kind: 'conversation',
      workspace,
      occurredAt: new Date().toISOString(),
      status,
      goal: payload.goal,
      mode: payload.mode,
      success,
      llmTurns: payload.llm_turns,
      retrievalSelected: payload.retrieval?.selected,
      retrievalTotal: payload.retrieval?.total_candidates,
    });
  }

  recordConversationError(
    workspaceKey: string | undefined,
    goal: string,
    errorMessage: string,
  ): void {
    const workspace = workspaceKey?.trim() || 'default';

    this.#appendActivity(workspaceKey, {
      id: this.#createActivityId(),
      kind: 'error',
      workspace,
      occurredAt: new Date().toISOString(),
      status: 'error',
      goal,
      errorMessage,
    });
  }

  recordKnowledgeActivity(
    workspaceKey: string | undefined,
    query: string,
    resultsTotal: number,
  ): void {
    const trimmed = query.trim();

    if (trimmed.length === 0) {
      return;
    }

    const workspace = workspaceKey?.trim() || 'default';

    this.#appendActivity(workspaceKey, {
      id: this.#createActivityId(),
      kind: 'knowledge',
      workspace,
      occurredAt: new Date().toISOString(),
      status: resultsTotal > 0 ? 'success' : 'info',
      query: trimmed,
      resultsTotal,
    });
  }

  recordCorrectionActivity(
    workspaceKey: string | undefined,
    correction: string,
    outcome: CorrectionActivityOutcome,
    relatedGoal?: string,
  ): void {
    const workspace = workspaceKey?.trim() || 'default';

    if (outcome.status === 'recorded') {
      this.#appendActivity(workspaceKey, {
        id: this.#createActivityId(),
        kind: 'correction',
        workspace,
        occurredAt: new Date().toISOString(),
        status: 'success',
        correction,
        goal: relatedGoal,
        correctionStatus: outcome.status,
        recordId: outcome.recordId,
      });
      return;
    }

    if (outcome.status === 'no_prior_turn' || outcome.status === 'llm_required') {
      this.#appendActivity(workspaceKey, {
        id: this.#createActivityId(),
        kind: 'error',
        workspace,
        occurredAt: new Date().toISOString(),
        status: 'warning',
        correction,
        goal: relatedGoal,
        correctionStatus: outcome.status,
        errorMessage: outcome.status,
      });
    }
  }

  getActivity(
    workspaceKey: string | undefined,
    options?: { limit?: number; type?: ActivityItemType },
  ): ActivityResponseProduct {
    const key = workspaceKey?.trim() || 'default';
    this.#bootstrapWorkspace(key);

    const events = this.#activityLog.get(key) ?? [];

    return mapActivityEventsToProduct(key, events, options);
  }

  async getActivityWithGovernance(
    workspaceKey: string | undefined,
    options?: { limit?: number; type?: ActivityItemType },
  ): Promise<ActivityResponseProduct> {
    this.#bootstrapWorkspace(workspaceKey);
    await this.#mergeGovernanceActivity(workspaceKey);

    return this.getActivity(workspaceKey, options);
  }

  async getOrCreate(workspaceKey: string | undefined): Promise<ChatSessionState> {
    const key = workspaceKey?.trim() || 'default';
    this.#bootstrapWorkspace(key);

    const existing = this.#sessions.get(key);

    if (existing !== undefined) {
      return existing;
    }

    const client =
      key === 'default'
        ? this.#atlasService.createMemoryClient()
        : await this.#buildBrandClient(key);

    const persisted = readPersistedConversation(key);
    const session = createChatSession(client, persisted?.sessionId ?? createChatSessionId());

    if (persisted !== undefined) {
      this.#applyPersistedConversation(session, persisted);
    }

    this.#sessions.set(key, session);

    return session;
  }

  async #buildBrandClient(slug: string) {
    const paths = resolveWorkspacePaths(slug, resolveWebWorkspacesRoot());
    const profile = loadOrCreateBrandProfile(paths, slug);
    const feedbackContext = await loadRecentFeedbackContext(paths.memoryFilePath);
    const contextPrompt = combineBrandContextPrompt(
      renderProfileAsContext(profile),
      feedbackContext,
    );

    return this.#atlasService.createBrandClient(paths, contextPrompt);
  }

  get atlasService(): AtlasService {
    return this.#atlasService;
  }

  /**
   * Drops cached Atlas clients so the next request builds them with the current
   * LLM configuration (used after saving LLM settings from the web page).
   * Conversations are rebuilt from their persisted history, as after a restart.
   */
  resetLlmClients(): void {
    this.#atlasService = this.#createAtlasService();
    this.#sessions.clear();
  }

  recordDeterministicExchange(
    workspaceKey: string | undefined,
    userContent: string,
    assistantContent: string,
  ): void {
    const key = workspaceKey?.trim() || 'default';
    const existing = this.#deterministicHistory.get(key) ?? [];

    this.#deterministicHistory.set(key, [
      ...existing,
      { role: 'user', content: userContent.trim() },
      { role: 'assistant', content: assistantContent.trim() },
    ]);

    this.#persistDeterministicConversation(workspaceKey);
  }

  getConversationHistory(
    session: ChatSessionState,
    workspaceKey: string | undefined,
  ): HistoryResponseProduct {
    const key = workspaceKey?.trim() || 'default';
    this.#bootstrapWorkspace(key);
    const stamps = this.#historyTimestamps.get(key) ?? new Map<number, string>();
    const sources = this.#historySources.get(key) ?? new Map<number, ChatSourcesProduct>();

    const fromSession = session.history
      .map((message, index) =>
        Object.freeze({
          role: message.role,
          content: message.content,
          ...(stamps.has(index) ? { createdAt: stamps.get(index) } : {}),
          ...(sources.has(index) ? { sources: sources.get(index) } : {}),
        }),
      )
      .filter(
        (message) =>
          (message.role === 'user' || message.role === 'assistant') &&
          message.content.trim().length > 0,
      );

    if (fromSession.length > 0) {
      return mapSessionHistoryToProduct(
        key,
        fromSession,
        session.lastTurn !== undefined && session.client.llm.isConfigured(),
      );
    }

    const persisted = readPersistedConversation(key);
    const deterministic =
      persisted?.deterministicHistory ??
      (this.#deterministicHistory.get(key) ?? []).map((message, index) =>
        Object.freeze({
          role: message.role,
          content: message.content,
          createdAt: new Date(Date.parse('2026-01-01T00:00:00.000Z') + index * 1000).toISOString(),
        }),
      );

    return mapSessionHistoryToProduct(key, deterministic, false);
  }

  async searchKnowledge(
    workspaceKey: string | undefined,
    query: string,
  ): Promise<KnowledgeSearchResponseProduct> {
    const key = workspaceKey?.trim() || 'default';
    const trimmedQuery = query.trim();

    if (trimmedQuery.length === 0) {
      return mapKnowledgeSearchToProduct(key, {
        query: trimmedQuery,
        total: 0,
        records: Object.freeze([]),
      });
    }

    const session = await this.getOrCreate(workspaceKey);
    const result = await session.client.retrieval.searchContent({ query: trimmedQuery });

    return mapKnowledgeSearchToProduct(key, result);
  }

  async listKnowledgeDocuments(
    workspaceKey: string | undefined,
    folderFilter?: string,
  ): Promise<KnowledgeDocumentsResponseProduct> {
    const key = workspaceKey?.trim() || 'default';
    const session = await this.getOrCreate(workspaceKey);
    const result = await session.client.memory.listRecords({ recordType: 'document' });
    const mapped = mapKnowledgeDocumentsToProduct(key, result.records, folderFilter);
    const folders = mergeKnowledgeFolderLists(
      listStoredKnowledgeFolders(workspaceKey),
      mapped.folders,
    );

    return Object.freeze({
      ...mapped,
      folders,
    });
  }

  /**
   * Permanently deletes an uploaded document: its fragments and its KnowledgeObject record.
   * Uses the memory engine's own delete (public via memory.getEngine()), which also removes
   * the records from the search index, so the assistant no longer retrieves them.
   */
  async deleteKnowledgeDocument(
    workspaceKey: string | undefined,
    documentId: string,
  ): Promise<{ readonly documentId: string; readonly fileName: string; readonly deleted: number }> {
    const id = documentId.trim();

    if (id.length === 0) {
      throw new KnowledgeUploadError(400, t('knowledge.deleteErrorInvalid'));
    }

    const session = await this.getOrCreate(workspaceKey);
    const { records } = await session.client.memory.listRecords();
    const targets = records.filter(
      (record) => record.metadata.source === 'upload' && record.metadata.documentId === id,
    );

    if (targets.length === 0) {
      throw new KnowledgeUploadError(404, t('knowledge.deleteErrorNotFound'));
    }

    const engine = session.client.memory.getEngine();

    // Sequential: the memory engine rejects concurrent operations.
    for (const record of targets) {
      const result = await engine.delete(record);

      if (!result.ok) {
        throw new Error(result.error.message);
      }
    }

    const fileName = targets.find((record) => typeof record.metadata.fileName === 'string')
      ?.metadata.fileName;

    return Object.freeze({
      documentId: id,
      fileName: typeof fileName === 'string' ? fileName : id,
      deleted: targets.length,
    });
  }

  listKnowledgeFolders(workspaceKey: string | undefined): KnowledgeFoldersResponseProduct {
    const key = workspaceKey?.trim() || 'default';
    const stored = listStoredKnowledgeFolders(workspaceKey);

    return mapKnowledgeFoldersToProduct(key, stored);
  }

  createKnowledgeFolder(
    workspaceKey: string | undefined,
    folderInput: string,
  ): KnowledgeFoldersResponseProduct {
    const key = workspaceKey?.trim() || 'default';
    const folders = createStoredKnowledgeFolder(workspaceKey, folderInput);

    return mapKnowledgeFoldersToProduct(key, folders);
  }

  #createKnowledgeDocumentId(): string {
    return `doc.${Date.now()}.${Math.random().toString(36).slice(2, 10)}`;
  }

  async uploadKnowledgeDocument(
    workspaceKey: string | undefined,
    fileName: string,
    buffer: Buffer,
    folderInput?: string,
  ): Promise<KnowledgeUploadResponseProduct> {
    const extension = resolveSupportedExtension(fileName);

    if (extension === undefined) {
      const invalidExtension = fileName.includes('.')
        ? fileName.slice(fileName.lastIndexOf('.') + 1).toLowerCase()
        : fileName.toLowerCase();

      throw new KnowledgeUploadError(400, formatUnsupportedExtensionMessage(invalidExtension));
    }

    const session = await this.getOrCreate(workspaceKey);
    const recordIds: string[] = [];
    const uploadedAt = new Date().toISOString();
    const folder = resolveKnowledgeFolder(folderInput);
    const documentId = this.#createKnowledgeDocumentId();
    registerKnowledgeFolderIfMissing(workspaceKey, folder);
    const workspace = workspaceKey?.trim() || 'default';
    const ingest = prepareIngestedDocumentKnowledge({
      documentId,
      fileName,
      fileType: extension,
      folder,
      workspace,
      uploadedAt,
    });

    await storeIngestedDocumentKnowledgeObject(session.client.memory, ingest);

    if (isExcelExtension(extension)) {
      const workbook = extractExcelWorkbook(buffer, fileName);
      const excelChunks = chunkExcelWorkbook(workbook);

      if (excelChunks.length === 0) {
        throw new KnowledgeUploadError(422, EMPTY_EXTRACTION_MESSAGE);
      }

      for (let index = 0; index < excelChunks.length; index += 1) {
        const excelChunk = excelChunks[index];

        if (excelChunk === undefined || excelChunk.content.length === 0) {
          continue;
        }

        const stored = await storeIngestedDocumentChunk(session.client.memory, {
          ingest,
          content: labelKnowledgeChunk(fileName, index, excelChunks.length, excelChunk.content),
          chunk: {
            chunkIndex: index,
            totalChunks: excelChunks.length,
            sheetName: excelChunk.sheetName,
            sheetIndex: excelChunk.sheetIndex,
            totalSheets: excelChunk.totalSheets,
            rowStart: excelChunk.rowStart,
            rowEnd: excelChunk.rowEnd,
          },
        });

        recordIds.push(stored.recordId);
      }

      if (recordIds.length === 0) {
        throw new KnowledgeUploadError(422, EMPTY_EXTRACTION_MESSAGE);
      }

      this.recordKnowledgeUploadActivity(workspaceKey, fileName, recordIds.length);

      return Object.freeze({
        documentId,
        fileName,
        folder,
        chunks: recordIds.length,
        sheetCount: workbook.sheets.length,
        recordIds: Object.freeze([...recordIds]),
      });
    }

    const extracted = assertExtractedText(await extractTextFromBuffer(buffer, extension, fileName));
    const chunks = chunkText(extracted);

    for (let index = 0; index < chunks.length; index += 1) {
      const chunkTextValue = chunks[index];

      if (chunkTextValue === undefined || chunkTextValue.length === 0) {
        continue;
      }

      const stored = await storeIngestedDocumentChunk(session.client.memory, {
        ingest,
        content: labelKnowledgeChunk(fileName, index, chunks.length, chunkTextValue),
        chunk: {
          chunkIndex: index,
          totalChunks: chunks.length,
        },
      });

      recordIds.push(stored.recordId);
    }

    if (recordIds.length === 0) {
      throw new KnowledgeUploadError(422, EMPTY_EXTRACTION_MESSAGE);
    }

    this.recordKnowledgeUploadActivity(workspaceKey, fileName, recordIds.length);

    return Object.freeze({
      documentId,
      fileName,
      folder,
      chunks: recordIds.length,
      recordIds: Object.freeze([...recordIds]),
    });
  }

  recordKnowledgeUploadActivity(
    workspaceKey: string | undefined,
    fileName: string,
    chunks: number,
  ): void {
    const workspace = workspaceKey?.trim() || 'default';

    this.#appendActivity(workspaceKey, {
      id: this.#createActivityId(),
      kind: 'knowledge',
      workspace,
      occurredAt: new Date().toISOString(),
      status: 'success',
      query: `upload:${fileName}`,
      resultsTotal: chunks,
    });
  }

  #normalizeBrandId(workspaceKey: string | undefined): string {
    return workspaceKey?.trim() || 'default';
  }

  #toRawBrandProfile(profile: WorkspaceProfile): RawBrandProfile {
    return {
      name: profile.name,
      purpose: profile.purpose,
      tone: profile.tone,
      processes: profile.processes,
      clients: profile.clients,
      rules: profile.rules,
    };
  }

  #validateBrandName(name: string): string {
    const trimmed = name.trim();

    if (trimmed.length === 0) {
      throw new BrandValidationError('El nombre de la marca es obligatorio.');
    }

    if (trimmed.length > MAX_BRAND_NAME_LENGTH) {
      throw new BrandValidationError('El nombre es demasiado largo.');
    }

    return trimmed;
  }

  async #buildBrandRecord(id: string): Promise<RawBrandRecord> {
    let profile: RawBrandProfile;

    if (id === 'default') {
      profile = {
        name: 'General',
        purpose: '',
        tone: '',
        processes: [],
        clients: [],
        rules: [],
      };
    } else {
      const paths = resolveWorkspacePaths(id, resolveWebWorkspacesRoot());
      profile = this.#toRawBrandProfile(loadOrCreateBrandProfile(paths, id));
    }

    const workspaceKey = id === 'default' ? undefined : id;
    let knowledgeCount: number | undefined;

    try {
      const session = await this.getOrCreate(workspaceKey);
      const result = await session.client.memory.listRecords();
      knowledgeCount = result.records.filter((record) => record.type !== 'KnowledgeObject').length;
    } catch {
      knowledgeCount = undefined;
    }

    const activity = await this.getActivityWithGovernance(workspaceKey, { limit: 3 });
    const recentActivity = activity.items.length > 0 ? activity.items : undefined;

    return {
      id,
      profile,
      ...(knowledgeCount !== undefined ? { knowledgeCount } : {}),
      ...(recentActivity !== undefined ? { recentActivity } : {}),
    };
  }

  async listBrands(activeBrandId?: string): Promise<BrandsResponseProduct> {
    const active = this.#normalizeBrandId(activeBrandId);
    const records: RawBrandRecord[] = [await this.#buildBrandRecord('default')];

    for (const slug of listWorkspaces(resolveWebWorkspacesRoot())) {
      records.push(await this.#buildBrandRecord(slug));
    }

    return mapBrandsToProduct(records, active);
  }

  async createBrand(
    name: string,
    purpose?: string,
    activeBrandId?: string,
  ): Promise<CreateBrandResponseProduct> {
    const trimmedName = this.#validateBrandName(name);

    let paths: WorkspacePaths;

    try {
      paths = resolveWorkspacePaths(trimmedName, resolveWebWorkspacesRoot());
    } catch {
      throw new BrandValidationError('Revisa el nombre e inténtalo nuevamente.');
    }

    const slug = paths.slug;
    const workspacesRoot = resolveWebWorkspacesRoot();

    if (slug === 'default') {
      throw new BrandReservedError();
    }

    if (listWorkspaces(workspacesRoot).includes(slug)) {
      throw new BrandDuplicateError();
    }

    let profile = loadOrCreateBrandProfile(paths, trimmedName);
    const trimmedPurpose = purpose?.trim() ?? '';

    if (trimmedPurpose.length > 0) {
      profile = {
        ...profile,
        purpose: trimmedPurpose,
      };
      writeFileSync(paths.profilePath, `${JSON.stringify(profile, null, 2)}\n`, 'utf8');
    }

    const record = await this.#buildBrandRecord(slug);
    return mapCreateBrandResponse(record, this.#normalizeBrandId(activeBrandId));
  }
}
