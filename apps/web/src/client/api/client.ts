import type { ChatApiPayload } from '../../presentation/map-chat-response.js';
import type { ActivityItemType, ActivityResponseProduct } from '../../presentation/map-activity.js';
import type {
  BrandsResponseProduct,
  CreateBrandResponseProduct,
} from '../../presentation/map-brand.js';
import type { HistoryResponseProduct } from '../../presentation/map-history.js';
import type { KnowledgeSearchResponseProduct } from '../../presentation/map-knowledge.js';
import type { KnowledgeDocumentsResponseProduct } from '../../presentation/map-knowledge-documents.js';
import type { KnowledgeFoldersResponseProduct } from '../../presentation/map-knowledge-folders.js';
import { extractApiErrorMessage } from '../../lib/format-atlas-error.js';
import type { KnowledgeUploadResponseProduct } from '../../presentation/map-knowledge-upload.js';
import type { ReviewsResponseProduct } from '../../presentation/reviews.js';
import type { ClientDetailProduct, ClientsResponseProduct } from '../../presentation/clients.js';
import type {
  LlmConnectionTestResult,
  LlmSettingsInput,
  LlmSettingsView,
} from '../../presentation/llm-settings.js';
import { getState } from '../state/app-state.js';

export interface CorrectionApiPayload {
  readonly status: 'recorded' | 'usage' | 'llm_required' | 'no_prior_turn';
  readonly message: string;
  readonly recordId?: string;
}

export interface WorkspacesResponse {
  readonly workspaces: readonly string[];
}

function workspaceBody(slug: string): { workspace?: string } {
  return slug === 'default' ? {} : { workspace: slug };
}

export async function fetchWorkspaces(): Promise<WorkspacesResponse> {
  const response = await fetch('/api/workspaces');

  if (!response.ok) {
    throw new Error('Unable to load workspaces');
  }

  return response.json() as Promise<WorkspacesResponse>;
}

function brandsQuery(activeWorkspace: string): string {
  const params = new URLSearchParams();
  params.set('activeWorkspace', activeWorkspace);
  return `?${params.toString()}`;
}

export async function fetchBrands(activeWorkspace: string): Promise<BrandsResponseProduct> {
  const response = await fetch(`/api/brands${brandsQuery(activeWorkspace)}`);
  const payload = (await response.json()) as BrandsResponseProduct & { error?: string };

  if (!response.ok) {
    throw new Error(payload.error ?? 'Unable to load brands');
  }

  return payload;
}

export class BrandApiError extends Error {
  readonly status: number;
  readonly technical?: string;

  constructor(message: string, status: number, technical?: string) {
    super(message);
    this.name = 'BrandApiError';
    this.status = status;
    this.technical = technical;
  }
}

export async function createBrand(
  name: string,
  purpose?: string,
): Promise<CreateBrandResponseProduct> {
  const response = await fetch('/api/brands', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name,
      ...(purpose !== undefined ? { purpose } : {}),
      activeWorkspace: getState().activeWorkspace,
    }),
  });

  const payload = (await response.json()) as CreateBrandResponseProduct & {
    error?: string;
    technical?: string;
  };

  if (!response.ok) {
    throw new BrandApiError(
      payload.error ?? 'Unable to create brand',
      response.status,
      payload.technical,
    );
  }

  return payload;
}

function historyQuery(slug: string): string {
  return slug === 'default' ? '' : `?workspace=${encodeURIComponent(slug)}`;
}

export async function fetchHistory(slug: string): Promise<HistoryResponseProduct> {
  const response = await fetch(`/api/history${historyQuery(slug)}`);

  if (!response.ok) {
    throw new Error('Unable to load history');
  }

  return response.json() as Promise<HistoryResponseProduct>;
}

export async function searchKnowledge(
  slug: string,
  query: string,
): Promise<KnowledgeSearchResponseProduct> {
  const params = new URLSearchParams();

  if (slug !== 'default') {
    params.set('workspace', slug);
  }

  params.set('query', query);

  const response = await fetch(`/api/knowledge/search?${params.toString()}`);
  const payload = (await response.json()) as KnowledgeSearchResponseProduct & { error?: string };

  if (!response.ok) {
    throw new Error(payload.error ?? 'Knowledge search failed');
  }

  return payload;
}

export async function fetchKnowledgeFolders(
  slug: string,
): Promise<KnowledgeFoldersResponseProduct> {
  const params = new URLSearchParams();

  if (slug !== 'default') {
    params.set('workspace', slug);
  }

  const query = params.toString();
  const response = await fetch(
    query.length > 0 ? `/api/knowledge/folders?${query}` : '/api/knowledge/folders',
  );
  const payload = (await response.json()) as KnowledgeFoldersResponseProduct & { error?: string };

  if (!response.ok) {
    throw new Error(payload.error ?? 'Knowledge folders request failed');
  }

  return payload;
}

export async function createKnowledgeFolder(
  slug: string,
  name: string,
): Promise<KnowledgeFoldersResponseProduct> {
  const response = await fetch('/api/knowledge/folders', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...(slug !== 'default' ? { workspace: slug } : {}),
      name,
    }),
  });
  const payload = (await response.json()) as KnowledgeFoldersResponseProduct & { error?: string };

  if (!response.ok) {
    throw new Error(payload.error ?? 'Knowledge folder create failed');
  }

  return payload;
}

export async function deleteKnowledgeDocument(
  slug: string,
  documentId: string,
): Promise<{ documentId: string; fileName: string; deleted: number }> {
  const query = slug === 'default' ? '' : `?workspace=${encodeURIComponent(slug)}`;
  const response = await fetch(
    `/api/knowledge/documents/${encodeURIComponent(documentId)}${query}`,
    { method: 'DELETE' },
  );
  const payload = (await response.json()) as {
    documentId: string;
    fileName: string;
    deleted: number;
    error?: string;
  };

  if (!response.ok) {
    throw new Error(payload.error ?? 'Delete document request failed');
  }

  return payload;
}

export async function fetchKnowledgeDocuments(
  slug: string,
  folder?: string,
): Promise<KnowledgeDocumentsResponseProduct> {
  const params = new URLSearchParams();

  if (slug !== 'default') {
    params.set('workspace', slug);
  }

  if (folder !== undefined && folder !== 'all') {
    params.set('folder', folder);
  }

  const query = params.toString();
  const response = await fetch(
    query.length > 0 ? `/api/knowledge/documents?${query}` : '/api/knowledge/documents',
  );
  const payload = (await response.json()) as KnowledgeDocumentsResponseProduct & { error?: string };

  if (!response.ok) {
    throw new Error(payload.error ?? 'Knowledge documents request failed');
  }

  return payload;
}

function activityQuery(
  slug: string,
  options?: { limit?: number; type?: ActivityItemType },
): string {
  const params = new URLSearchParams();

  if (slug !== 'default') {
    params.set('workspace', slug);
  }

  if (options?.limit !== undefined) {
    params.set('limit', String(options.limit));
  }

  if (options?.type !== undefined) {
    params.set('type', options.type);
  }

  const query = params.toString();
  return query.length > 0 ? `?${query}` : '';
}

export async function fetchReviews(slug: string): Promise<ReviewsResponseProduct> {
  const query = slug === 'default' ? '' : `?workspace=${encodeURIComponent(slug)}`;
  const response = await fetch(`/api/reviews${query}`);
  const payload = (await response.json()) as ReviewsResponseProduct & { error?: string };

  if (!response.ok) {
    throw new Error(payload.error ?? 'Reviews request failed');
  }

  return payload;
}

export async function fetchClients(slug: string): Promise<ClientsResponseProduct> {
  const query = slug === 'default' ? '' : `?workspace=${encodeURIComponent(slug)}`;
  const response = await fetch(`/api/clients${query}`);
  const payload = (await response.json()) as ClientsResponseProduct & { error?: string };

  if (!response.ok) {
    throw new Error(payload.error ?? 'Clients request failed');
  }

  return payload;
}

export async function fetchClientDetail(
  slug: string,
  clientId: string,
): Promise<ClientDetailProduct> {
  const params = new URLSearchParams({ clientId });

  if (slug !== 'default') {
    params.set('workspace', slug);
  }

  const response = await fetch(`/api/clients/detail?${params.toString()}`);
  const payload = (await response.json()) as ClientDetailProduct & { error?: string };

  if (!response.ok) {
    throw new Error(payload.error ?? 'Client detail request failed');
  }

  return payload;
}

export async function recordReviewResult(
  slug: string,
  decisionId: string,
  content: string,
  recordedBy: string,
): Promise<{ evidenceId: string; reviews: ReviewsResponseProduct }> {
  const response = await fetch('/api/reviews/result', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...workspaceBody(slug), decisionId, content, recordedBy }),
  });
  const payload = (await response.json()) as {
    evidenceId: string;
    reviews: ReviewsResponseProduct;
    error?: string;
  };

  if (!response.ok) {
    throw new Error(payload.error ?? 'Review result request failed');
  }

  return payload;
}

export async function fetchActivity(
  slug: string,
  options?: { limit?: number; type?: ActivityItemType },
): Promise<ActivityResponseProduct> {
  const response = await fetch(`/api/activity${activityQuery(slug, options)}`);
  const payload = (await response.json()) as ActivityResponseProduct & { error?: string };

  if (!response.ok) {
    throw new Error(payload.error ?? 'Activity request failed');
  }

  return payload;
}

export type KnowledgeUploadPhase = 'uploading' | 'reading' | 'indexing' | 'available' | 'error';

export interface KnowledgeUploadProgress {
  readonly phase: KnowledgeUploadPhase;
  readonly progress: number;
  readonly fileName: string;
}

export async function uploadKnowledgeDocument(
  slug: string,
  file: File,
  onProgress?: (progress: KnowledgeUploadProgress) => void,
  folder?: string,
): Promise<KnowledgeUploadResponseProduct> {
  const formData = new FormData();
  formData.append('file', file);

  if (slug !== 'default') {
    formData.append('workspace', slug);
  }

  if (folder !== undefined && folder.trim().length > 0) {
    formData.append('folder', folder.trim());
  }

  const report = (phase: KnowledgeUploadPhase, progress: number): void => {
    onProgress?.({ phase, progress, fileName: file.name });
  };

  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    let readingTimer: ReturnType<typeof setTimeout> | undefined;
    let indexingTimer: ReturnType<typeof setTimeout> | undefined;

    const clearTimers = (): void => {
      if (readingTimer !== undefined) {
        clearTimeout(readingTimer);
        readingTimer = undefined;
      }

      if (indexingTimer !== undefined) {
        clearTimeout(indexingTimer);
        indexingTimer = undefined;
      }
    };

    report('uploading', 2);

    xhr.upload.addEventListener('progress', (event) => {
      if (event.lengthComputable && event.total > 0) {
        const uploadPercent = Math.round((event.loaded / event.total) * 45);
        report('uploading', Math.max(5, uploadPercent));
      }
    });

    xhr.upload.addEventListener('load', () => {
      report('reading', 52);
      readingTimer = setTimeout(() => {
        report('indexing', 68);
      }, 350);
      indexingTimer = setTimeout(() => {
        report('indexing', 82);
      }, 1100);
    });

    xhr.addEventListener('load', () => {
      clearTimers();

      let payload: KnowledgeUploadResponseProduct & { error?: string };

      try {
        payload = JSON.parse(xhr.responseText) as KnowledgeUploadResponseProduct & {
          error?: string;
        };
      } catch {
        report('error', 0);
        reject(new Error('Knowledge upload failed'));
        return;
      }

      if (xhr.status >= 200 && xhr.status < 300) {
        report('available', 100);
        resolve(payload);
        return;
      }

      report('error', 0);
      reject(new Error(extractApiErrorMessage(payload, 'Knowledge upload failed')));
    });

    xhr.addEventListener('error', () => {
      clearTimers();
      report('error', 0);
      reject(new Error('Knowledge upload failed'));
    });

    xhr.addEventListener('abort', () => {
      clearTimers();
      report('error', 0);
      reject(new Error('Knowledge upload failed'));
    });

    xhr.open('POST', '/api/knowledge/upload');
    xhr.send(formData);
  });
}

export async function sendChatMessage(slug: string, goal: string): Promise<ChatApiPayload> {
  const response = await fetch('/api/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ goal, ...workspaceBody(slug) }),
  });

  const payload = (await response.json()) as ChatApiPayload & { error?: string };

  if (!response.ok) {
    throw new Error(extractApiErrorMessage(payload, 'Chat request failed'));
  }

  return payload;
}

export async function startNewConversation(
  slug: string,
): Promise<{ conversationId: string; archivedAs?: string }> {
  const response = await fetch('/api/conversation/new', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(workspaceBody(slug)),
  });
  const payload = (await response.json()) as {
    conversationId: string;
    archivedAs?: string;
    error?: string;
  };

  if (!response.ok) {
    throw new Error(payload.error ?? 'New conversation request failed');
  }

  return payload;
}

export async function sendCorrection(
  slug: string,
  correction: string,
): Promise<CorrectionApiPayload> {
  const response = await fetch('/api/correct', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ correction, ...workspaceBody(slug) }),
  });

  const payload = (await response.json()) as CorrectionApiPayload & { error?: string };

  if (!response.ok) {
    throw new Error(extractApiErrorMessage(payload, 'Correction request failed'));
  }

  return payload;
}

export class SettingsApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'SettingsApiError';
    this.status = status;
  }
}

async function readSettingsResponse<T>(response: Response, fallback: string): Promise<T> {
  const payload = (await response.json().catch(() => ({}))) as T & { error?: string };

  if (!response.ok) {
    throw new SettingsApiError(payload.error ?? fallback, response.status);
  }

  return payload;
}

export async function fetchLlmSettings(): Promise<LlmSettingsView> {
  const response = await fetch('/api/settings/llm');

  return readSettingsResponse<LlmSettingsView>(response, 'Unable to load LLM settings');
}

export async function saveLlmSettings(input: LlmSettingsInput): Promise<LlmSettingsView> {
  const response = await fetch('/api/settings/llm', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });

  return readSettingsResponse<LlmSettingsView>(response, 'Unable to save LLM settings');
}

export async function resetLlmSettings(): Promise<LlmSettingsView> {
  const response = await fetch('/api/settings/llm', { method: 'DELETE' });

  return readSettingsResponse<LlmSettingsView>(response, 'Unable to reset LLM settings');
}

/** Tests the proposed settings, or the effective ones when `input` is omitted. */
export async function testLlmSettings(input?: LlmSettingsInput): Promise<LlmConnectionTestResult> {
  const response = await fetch('/api/settings/llm/test', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input ?? {}),
  });
  const payload = (await response.json().catch(() => ({}))) as Partial<LlmConnectionTestResult> & {
    error?: string;
  };

  if (typeof payload.ok === 'boolean' && typeof payload.message === 'string') {
    return payload as LlmConnectionTestResult;
  }

  throw new SettingsApiError(payload.error ?? 'Unable to test LLM settings', response.status);
}
