#!/usr/bin/env node
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { applyCorrection, executeChatTurn, listWorkspaces } from '@atlas/cli';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';

import { formatWebUrl, resolveWebHost, resolveWebPort } from './config.js';
import { formatAtlasError } from './lib/format-atlas-error.js';
import { registerLlmSettingsRoutes } from './lib/llm-settings/routes.js';
import { ReviewResultError } from './lib/reviews/record-review-result.js';
import { ClientNotFoundError } from './lib/clients/build-clients.js';
import { t } from './i18n/index.js';
import {
  resolveLlmSettingsFilePath,
  resolveSavedAtlasLlmOptions,
} from './lib/llm-settings/settings-store.js';
import { loadEnvFromFile } from './lib/load-env.js';
import { MAX_UPLOAD_BYTES } from './lib/knowledge-upload/constants.js';
import { normalizeKnowledgeFolder } from './lib/knowledge-upload/folder.js';
import { KnowledgeUploadError } from './lib/knowledge-upload/upload-errors.js';
import {
  BrandDuplicateError,
  BrandReservedError,
  BrandValidationError,
} from './presentation/brand-errors.js';
import type { ChatSourcesProduct } from './presentation/chat-sources.js';
import { mapChatResponse } from './presentation/map-chat-response.js';
import { resolveWebWorkspacesRoot } from './lib/web-persistence/workspace-storage-paths.js';
import type { ActivityItemType } from './presentation/map-activity.js';
import { SessionStore } from './session-store.js';

loadEnvFromFile();

function resolveWorkspaceParam(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function resolveQueryParam(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function resolveFolderParam(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }

  const trimmed = value.trim();

  if (trimmed.length === 0 || trimmed === 'all') {
    return undefined;
  }

  return normalizeKnowledgeFolder(trimmed);
}

async function handleKnowledgeSearch(
  sessionStore: SessionStore,
  workspace: string | undefined,
  query: string,
  response: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const payload = await sessionStore.searchKnowledge(workspace, query);
    sessionStore.recordKnowledgeActivity(workspace, query, payload.total);
    response.json(payload);
  } catch (error) {
    next(error);
  }
}

function resolveLimitParam(value: unknown): number | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }

  const parsed = Number.parseInt(value, 10);

  if (Number.isNaN(parsed) || parsed <= 0) {
    return undefined;
  }

  return parsed;
}

function resolveActivityType(value: unknown): ActivityItemType | undefined {
  if (
    value === 'conversation' ||
    value === 'knowledge' ||
    value === 'correction' ||
    value === 'error'
  ) {
    return value;
  }

  return undefined;
}

const moduleDirectory = dirname(fileURLToPath(import.meta.url));
const publicDirectory = join(moduleDirectory, 'public');
const knowledgeUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_BYTES },
});

function handleKnowledgeUploadError(
  error: unknown,
  response: Response,
  _next: NextFunction,
): boolean {
  if (error instanceof KnowledgeUploadError) {
    response.status(error.statusCode).json({ error: error.message });
    return true;
  }

  if (error instanceof multer.MulterError) {
    if (error.code === 'LIMIT_FILE_SIZE') {
      response.status(400).json({
        error: `El archivo supera el límite de ${Math.floor(MAX_UPLOAD_BYTES / (1024 * 1024))}MB.`,
      });
      return true;
    }

    response.status(400).json({ error: error.message });
    return true;
  }

  return false;
}

export interface WebServerOptions {
  /** Defaults to ATLAS_LLM_SETTINGS_FILE or `.atlas/llm-settings.json` under the cwd. */
  readonly llmSettingsFilePath?: string;
  /** Used only by "Probar conexión"; injected in tests. */
  readonly fetchImpl?: typeof fetch;
  /** Clock for date-based views (Revisiones); injected in tests. */
  readonly now?: () => Date;
}

/**
 * Without an explicit SessionStore, the default one reads LLM settings saved from
 * /configuracion (they take precedence over ATLAS_LLM_*). An injected store is used as is.
 */
export function createWebServer(
  injectedSessionStore?: SessionStore,
  options: WebServerOptions = {},
): Express {
  const llmSettingsFilePath = options.llmSettingsFilePath ?? resolveLlmSettingsFilePath();
  const sessionStore =
    injectedSessionStore ??
    new SessionStore({ resolveLlmOptions: () => resolveSavedAtlasLlmOptions(llmSettingsFilePath) });
  const app = express();

  app.use(express.json({ limit: '1mb' }));
  app.use(express.static(publicDirectory));

  app.get('/api/health', (_request, response) => {
    response.json({ ok: true });
  });

  registerLlmSettingsRoutes(app, {
    sessionStore,
    filePath: llmSettingsFilePath,
    ...(options.fetchImpl !== undefined ? { fetchImpl: options.fetchImpl } : {}),
  });

  app.get('/api/workspaces', (_request, response) => {
    response.json({
      workspaces: ['default', ...listWorkspaces(resolveWebWorkspacesRoot())],
    });
  });

  app.get('/api/brands', async (request, response, next) => {
    try {
      const activeWorkspace =
        resolveWorkspaceParam(request.query.activeWorkspace) ??
        resolveWorkspaceParam(request.query.workspace);
      const payload = await sessionStore.listBrands(activeWorkspace);

      response.json(payload);
    } catch (error) {
      next(error);
    }
  });

  app.post('/api/brands', async (request, response, next) => {
    try {
      const name = typeof request.body?.name === 'string' ? request.body.name : '';
      const purpose = typeof request.body?.purpose === 'string' ? request.body.purpose : undefined;
      const activeWorkspace =
        resolveWorkspaceParam(request.body?.activeWorkspace) ??
        resolveWorkspaceParam(request.body?.workspace);
      const payload = await sessionStore.createBrand(name, purpose, activeWorkspace);

      response.status(201).json(payload);
    } catch (error) {
      if (
        error instanceof BrandDuplicateError ||
        error instanceof BrandValidationError ||
        error instanceof BrandReservedError
      ) {
        response.status(error.statusCode).json({
          error: error.message,
          technical: error.name,
        });
        return;
      }

      next(error);
    }
  });

  app.get('/api/history', async (request, response, next) => {
    try {
      const workspace = resolveWorkspaceParam(request.query.workspace);
      const session = await sessionStore.getOrCreate(workspace);
      const payload = sessionStore.getConversationHistory(session, workspace);

      response.json(payload);
    } catch (error) {
      next(error);
    }
  });

  app.get('/api/activity', async (request, response, next) => {
    try {
      const workspace = resolveWorkspaceParam(request.query.workspace);
      const payload = await sessionStore.getActivityWithGovernance(workspace, {
        limit: resolveLimitParam(request.query.limit),
        type: resolveActivityType(request.query.type),
      });

      response.json(payload);
    } catch (error) {
      next(error);
    }
  });

  app.get('/api/reviews', async (request, response, next) => {
    try {
      const workspace = resolveWorkspaceParam(request.query.workspace);
      const now = options.now?.() ?? new Date();

      response.json(await sessionStore.listReviews(workspace, now));
    } catch (error) {
      next(error);
    }
  });

  app.post('/api/conversation/new', (request, response, next) => {
    try {
      const workspace = resolveWorkspaceParam((request.body ?? {}).workspace);

      response.status(201).json(sessionStore.startNewConversation(workspace));
    } catch (error) {
      next(error);
    }
  });

  app.get('/api/decisions/export', async (request, response, next) => {
    try {
      const now = options.now?.() ?? new Date();
      const { fileName, csv } = await sessionStore.exportDecisionsCsv(
        resolveWorkspaceParam(request.query.workspace),
        now,
      );

      response.setHeader('content-type', 'text/csv; charset=utf-8');
      response.setHeader('content-disposition', `attachment; filename="${fileName}"`);
      response.setHeader('cache-control', 'no-store');
      response.send(csv);
    } catch (error) {
      next(error);
    }
  });

  app.get('/api/clients', async (request, response, next) => {
    try {
      const now = options.now?.() ?? new Date();

      response.json(
        await sessionStore.listClients(resolveWorkspaceParam(request.query.workspace), now),
      );
    } catch (error) {
      next(error);
    }
  });

  app.get('/api/clients/detail', async (request, response, next) => {
    try {
      const now = options.now?.() ?? new Date();
      const clientId = resolveQueryParam(request.query.clientId);

      response.json(
        await sessionStore.getClientDetail(
          resolveWorkspaceParam(request.query.workspace),
          clientId,
          now,
        ),
      );
    } catch (error) {
      if (error instanceof ClientNotFoundError) {
        response.status(404).json({ error: t('clients.notFound') });
        return;
      }

      next(error);
    }
  });

  app.post('/api/reviews/result', async (request, response, next) => {
    try {
      const body = (request.body ?? {}) as Record<string, unknown>;
      const now = options.now?.() ?? new Date();
      const payload = await sessionStore.recordReviewResult(
        resolveWorkspaceParam(body.workspace),
        { decisionId: body.decisionId, content: body.content, recordedBy: body.recordedBy },
        now,
      );

      response.status(201).json(payload);
    } catch (error) {
      if (error instanceof ReviewResultError) {
        response.status(error.statusCode).json({ error: error.message });
        return;
      }

      next(error);
    }
  });

  app.get('/api/knowledge/search', async (request, response, next) => {
    await handleKnowledgeSearch(
      sessionStore,
      resolveWorkspaceParam(request.query.workspace),
      resolveQueryParam(request.query.query),
      response,
      next,
    );
  });

  app.get('/api/memory/search', async (request, response, next) => {
    await handleKnowledgeSearch(
      sessionStore,
      resolveWorkspaceParam(request.query.workspace),
      resolveQueryParam(request.query.query),
      response,
      next,
    );
  });

  app.post('/api/knowledge/search', async (request, response, next) => {
    await handleKnowledgeSearch(
      sessionStore,
      resolveWorkspaceParam(request.body?.workspace),
      resolveQueryParam(request.body?.query),
      response,
      next,
    );
  });

  app.get('/api/knowledge/documents', async (request, response, next) => {
    try {
      const payload = await sessionStore.listKnowledgeDocuments(
        resolveWorkspaceParam(request.query.workspace),
        resolveFolderParam(request.query.folder),
      );

      response.json(payload);
    } catch (error) {
      next(error);
    }
  });

  app.get('/api/knowledge/folders', async (request, response, next) => {
    try {
      const payload = sessionStore.listKnowledgeFolders(
        resolveWorkspaceParam(request.query.workspace),
      );

      response.json(payload);
    } catch (error) {
      next(error);
    }
  });

  app.delete('/api/knowledge/documents/:documentId', async (request, response, next) => {
    try {
      const payload = await sessionStore.deleteKnowledgeDocument(
        resolveWorkspaceParam(request.query.workspace),
        String(request.params.documentId ?? ''),
      );

      response.json(payload);
    } catch (error) {
      if (handleKnowledgeUploadError(error, response, next)) {
        return;
      }

      next(error);
    }
  });

  app.post('/api/knowledge/folders', async (request, response, next) => {
    try {
      const name = typeof request.body?.name === 'string' ? request.body.name : '';
      const payload = sessionStore.createKnowledgeFolder(
        resolveWorkspaceParam(request.body?.workspace),
        name,
      );

      response.status(201).json(payload);
    } catch (error) {
      if (handleKnowledgeUploadError(error, response, next)) {
        return;
      }

      next(error);
    }
  });

  app.post('/api/knowledge/upload', (request, response, next) => {
    knowledgeUpload.single('file')(request, response, async (multerError) => {
      if (multerError !== undefined) {
        if (handleKnowledgeUploadError(multerError, response, next)) {
          return;
        }

        next(multerError);
        return;
      }

      try {
        const file = request.file;

        if (file === undefined) {
          response.status(400).json({ error: 'No se recibió ningún archivo.' });
          return;
        }

        const workspace = resolveWorkspaceParam(request.body?.workspace);
        const folder = typeof request.body?.folder === 'string' ? request.body.folder : undefined;
        const payload = await sessionStore.uploadKnowledgeDocument(
          workspace,
          file.originalname,
          file.buffer,
          folder,
        );

        response.json(payload);
      } catch (error) {
        if (handleKnowledgeUploadError(error, response, next)) {
          return;
        }

        next(error);
      }
    });
  });

  app.post('/api/chat', async (request, response, next) => {
    try {
      const goal = typeof request.body?.goal === 'string' ? request.body.goal.trim() : '';

      if (goal.length === 0) {
        response.status(400).json({ error: 'goal must not be empty' });
        return;
      }

      const workspace =
        typeof request.body?.workspace === 'string' ? request.body.workspace : undefined;
      const session = await sessionStore.getOrCreate(workspace);
      const payload = await executeChatTurn(sessionStore.atlasService, session, goal);
      let sources: ChatSourcesProduct | undefined;

      if (payload.mode === 'deterministic') {
        const view = mapChatResponse(payload);
        sessionStore.recordDeterministicExchange(workspace, goal, view.assistantMessage);
      } else {
        sources = await sessionStore.recordTurnSources(
          workspace,
          session,
          payload.retrieval.prior_goals,
        );
        sessionStore.persistSession(workspace, session);
      }

      sessionStore.recordConversationActivity(workspace, payload);
      response.json(sources !== undefined ? { ...payload, sources } : payload);
    } catch (error) {
      const workspace =
        typeof request.body?.workspace === 'string' ? request.body.workspace : undefined;
      const goal = typeof request.body?.goal === 'string' ? request.body.goal.trim() : '';
      const message = formatAtlasError(error);

      if (goal.length > 0) {
        sessionStore.recordConversationError(workspace, goal, message);
      }

      next(error);
    }
  });

  app.post('/api/correct', async (request, response, next) => {
    try {
      const correction =
        typeof request.body?.correction === 'string' ? request.body.correction.trim() : '';

      if (correction.length === 0) {
        response.status(400).json({ error: 'correction must not be empty' });
        return;
      }

      const workspace =
        typeof request.body?.workspace === 'string' ? request.body.workspace : undefined;
      const session = await sessionStore.getOrCreate(workspace);
      const outcome = await applyCorrection(session, correction);

      sessionStore.recordCorrectionActivity(workspace, correction, outcome, session.lastTurn?.goal);
      sessionStore.persistSession(workspace, session);

      response.json(outcome);
    } catch (error) {
      next(error);
    }
  });

  app.use((request, response, next) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      next();
      return;
    }

    if (request.path.startsWith('/api/')) {
      next();
      return;
    }

    response.sendFile(join(publicDirectory, 'index.html'), (sendError) => {
      if (sendError !== undefined) {
        next(sendError);
      }
    });
  });

  app.use((error: unknown, _request: Request, response: Response, _next: NextFunction) => {
    response.status(500).json({ error: formatAtlasError(error) });
  });

  return app;
}

export function startWebServer(sessionStore?: SessionStore): void {
  const host = resolveWebHost();
  const port = resolveWebPort();
  const app = createWebServer(sessionStore);

  app.listen(port, host, () => {
    process.stdout.write(`Atlas Web listening at ${formatWebUrl(host, port)}\n`);
  });
}

const isDirectExecution =
  process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1];

if (isDirectExecution) {
  startWebServer();
}
