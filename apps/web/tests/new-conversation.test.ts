import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { loadOrCreateBrandProfile, resolveWorkspacePaths } from '@atlas/cli';
import type { LlmProvider } from '@atlas/sdk';
import type { Express } from 'express';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createWebServer } from '../src/server.js';
import { SessionStore } from '../src/session-store.js';

const BRAND = 'demo-torres';

async function withServer<T>(app: Express, run: (baseUrl: string) => Promise<T>): Promise<T> {
  const server: Server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;

  try {
    return await run(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

/** Answers directly and records the conversation each request carried. No network. */
function recordingProvider(seen: string[][]): LlmProvider {
  return {
    id: 'fake',
    async complete(request: Parameters<LlmProvider['complete']>[0]) {
      seen.push(
        request.messages
          .filter((message) => message.role === 'user' || message.role === 'assistant')
          .map((message) => message.content),
      );
      return {
        message: { role: 'assistant', content: 'Respuesta ficticia.' },
        stopReason: 'end_turn',
        usage: { inputTokens: 1, outputTokens: 1 },
      };
    },
  };
}

describe('POST /api/conversation/new', () => {
  const savedCwd = process.cwd();
  const savedRoot = process.env.ATLAS_WORKSPACES_ROOT;
  let root = '';
  let brandDir = '';

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'atlas-new-conversation-'));
    process.chdir(root);
    process.env.ATLAS_WORKSPACES_ROOT = join(root, '.atlas', 'workspaces');
    brandDir = resolveWorkspacePaths(BRAND, process.env.ATLAS_WORKSPACES_ROOT).directory;
    loadOrCreateBrandProfile(
      resolveWorkspacePaths(BRAND, process.env.ATLAS_WORKSPACES_ROOT),
      'Demo Torres',
    );
  });

  afterEach(() => {
    process.chdir(savedCwd);
    if (savedRoot === undefined) {
      delete process.env.ATLAS_WORKSPACES_ROOT;
    } else {
      process.env.ATLAS_WORKSPACES_ROOT = savedRoot;
    }
    rmSync(root, { recursive: true, force: true });
  });

  it('archives the conversation and stops resending old turns to the model', async () => {
    const seen: string[][] = [];
    const provider = recordingProvider(seen);
    const store = new SessionStore({
      resolveLlmOptions: () => ({ provider, apiKey: 'fake', model: 'fake' }),
    });

    await withServer(createWebServer(store), async (baseUrl) => {
      const chat = (goal: string) =>
        fetch(`${baseUrl}/api/chat`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ goal, workspace: BRAND }),
        });

      await chat('Pregunta antigua ficticia');
      const oldConversation = JSON.parse(
        readFileSync(join(brandDir, 'conversation.json'), 'utf8'),
      ) as { conversationId: string };
      const activityBefore = readFileSync(join(brandDir, 'activity.json'), 'utf8');

      const response = await fetch(`${baseUrl}/api/conversation/new`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ workspace: BRAND }),
      });
      const payload = (await response.json()) as { conversationId: string; archivedAs: string };

      expect(response.status).toBe(201);
      expect(payload.conversationId).not.toBe(oldConversation.conversationId);
      expect(payload.archivedAs).toMatch(/^conversation\.archive-.+\.json$/);
      expect(existsSync(join(brandDir, 'conversation.json'))).toBe(false);
      expect(readFileSync(join(brandDir, payload.archivedAs), 'utf8')).toContain(
        'Pregunta antigua ficticia',
      );
      expect(readFileSync(join(brandDir, 'activity.json'), 'utf8')).toBe(activityBefore);

      const history = (await (await fetch(`${baseUrl}/api/history?workspace=${BRAND}`)).json()) as {
        messages: unknown[];
      };
      expect(history.messages).toEqual([]);

      await chat('Pregunta nueva ficticia');
    });

    // The first request saw only the old question; the one after "Nueva conversación" sees
    // only the new one.
    expect(seen[0]).toEqual(['Pregunta antigua ficticia']);
    expect(seen[seen.length - 1]).toEqual(['Pregunta nueva ficticia']);
    expect(
      readdirSync(brandDir).filter((name) => name.startsWith('conversation.archive-')),
    ).toHaveLength(1);
  });

  it('works when there is no conversation yet', async () => {
    await withServer(createWebServer(new SessionStore()), async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/conversation/new`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ workspace: BRAND }),
      });
      const payload = (await response.json()) as { conversationId: string; archivedAs?: string };

      expect(response.status).toBe(201);
      expect(payload.conversationId).toMatch(/^conversation\.demo-torres\./);
      expect(payload.archivedAs).toBeUndefined();
    });
  });
});
