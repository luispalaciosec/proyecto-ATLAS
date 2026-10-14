/**
 * @vitest-environment jsdom
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  PRIVACY_INDICATOR_ID,
  loadPrivacyIndicator,
  renderPrivacyDetails,
  updatePrivacyIndicator,
} from '../../src/client/lib/privacy-indicator.js';
import { renderSettings } from '../../src/client/pages/settings.js';
import {
  classifyLlmHost,
  describeLlmPrivacy,
  type LlmSettingsView,
} from '../../src/presentation/llm-settings.js';

const fetchLlmSettings = vi.fn();
const saveLlmSettings = vi.fn();

vi.mock('../../src/client/api/client.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/client/api/client.js')>();
  return {
    ...actual,
    fetchLlmSettings: (...args: unknown[]) => fetchLlmSettings(...args),
    saveLlmSettings: (...args: unknown[]) => saveLlmSettings(...args),
  };
});

async function flushUi(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
}

const ANTHROPIC_ENV: LlmSettingsView = {
  source: 'env',
  configured: true,
  provider: 'anthropic',
  model: 'claude-sonnet-5-5',
  hasApiKey: true,
  apiKeyMasked: '…a3f2',
};

const GEMINI: LlmSettingsView = {
  source: 'saved',
  configured: true,
  provider: 'gemini',
  baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/',
  model: 'gemini-test-model',
  hasApiKey: true,
  apiKeyMasked: '…b7c9',
};

const OLLAMA_LOCAL: LlmSettingsView = {
  source: 'saved',
  configured: true,
  provider: 'ollama',
  baseUrl: 'http://localhost:11434/v1',
  model: 'modelo-local-ficticio',
  hasApiKey: false,
};

describe('classifyLlmHost', () => {
  it.each([
    ['localhost', 'local'],
    ['app.localhost', 'local'],
    ['127.0.0.1', 'local'],
    ['::1', 'local'],
    ['[::1]', 'local'],
    ['192.168.1.50', 'private'],
    ['10.0.0.2', 'private'],
    ['172.16.0.1', 'private'],
    ['172.31.255.1', 'private'],
    ['nas.local', 'private'],
    ['172.32.0.1', 'external'],
    ['api.anthropic.com', 'external'],
    ['generativelanguage.googleapis.com', 'external'],
  ] as const)('%s → %s', (host, expected) => {
    expect(classifyLlmHost(host)).toBe(expected);
  });
});

describe('describeLlmPrivacy', () => {
  it('treats Anthropic without base URL as external (api.anthropic.com)', () => {
    expect(describeLlmPrivacy(ANTHROPIC_ENV)).toEqual({
      configured: true,
      provider: 'anthropic',
      model: 'claude-sonnet-5-5',
      host: 'api.anthropic.com',
      location: 'external',
      warnings: ['external'],
    });
  });

  it('adds the free-tier warning for Gemini', () => {
    expect(describeLlmPrivacy(GEMINI).warnings).toEqual(['external', 'freeTierUnknown']);
  });

  it('marks Ollama on this machine as local and on the LAN as private', () => {
    expect(describeLlmPrivacy(OLLAMA_LOCAL).location).toBe('local');
    expect(
      describeLlmPrivacy({ ...OLLAMA_LOCAL, baseUrl: 'http://192.168.1.50:11434/v1' }).location,
    ).toBe('private');
  });

  it('is conservative with an unreadable base URL and reports an unconfigured assistant', () => {
    expect(describeLlmPrivacy({ ...OLLAMA_LOCAL, baseUrl: 'no es una url' })).toMatchObject({
      location: 'external',
      warnings: ['external'],
    });
    expect(describeLlmPrivacy({ source: 'none', configured: false, hasApiKey: false })).toEqual({
      configured: false,
      warnings: [],
    });
  });
});

describe('privacy indicator in the header', () => {
  beforeEach(() => {
    document.body.innerHTML = `<span id="${PRIVACY_INDICATOR_ID}" hidden></span><main id="main"></main>`;
    fetchLlmSettings.mockReset();
    saveLlmSettings.mockReset();
  });

  it('shows provider, model and location, with the warnings as tooltip and never the key', async () => {
    fetchLlmSettings.mockResolvedValue(ANTHROPIC_ENV);

    await loadPrivacyIndicator();

    const indicator = document.getElementById(PRIVACY_INDICATOR_ID)!;
    expect(indicator.hidden).toBe(false);
    expect(indicator.textContent).toBe('IA: Anthropic (Claude) · claude-sonnet-5-5 · Externo');
    expect(indicator.dataset.location).toBe('external');
    expect(indicator.title).toContain('salen de este equipo hacia api.anthropic.com');
    expect(document.body.innerHTML).not.toContain('a3f2');
  });

  it('says when no assistant is configured and hides itself if the settings cannot load', async () => {
    updatePrivacyIndicator({ source: 'none', configured: false, hasApiKey: false });
    const indicator = document.getElementById(PRIVACY_INDICATOR_ID)!;
    expect(indicator.textContent).toBe('IA: sin configurar');
    expect(indicator.title).toContain('no envía datos a ningún proveedor');

    fetchLlmSettings.mockRejectedValue(new Error('offline'));
    await loadPrivacyIndicator();
    expect(indicator.hidden).toBe(true);
  });

  it('updates the header when settings are saved on /configuracion', async () => {
    fetchLlmSettings.mockResolvedValue(ANTHROPIC_ENV);
    saveLlmSettings.mockResolvedValue(GEMINI);
    const main = document.querySelector('#main') as HTMLElement;

    renderSettings(main);
    await flushUi();

    expect(document.getElementById(PRIVACY_INDICATOR_ID)?.textContent).toContain('Anthropic');
    expect(main.querySelector('.privacy-details')?.textContent).toContain('api.anthropic.com');

    (main.querySelector('#settings-form') as HTMLFormElement).dispatchEvent(
      new Event('submit', { cancelable: true }),
    );
    await flushUi();

    const indicator = document.getElementById(PRIVACY_INDICATOR_ID)!;
    expect(indicator.textContent).toBe(
      'IA: Google Gemini (vía OpenAI-compatible) · gemini-test-model · Externo',
    );
    expect(indicator.title).toContain('No uses el tier gratuito con datos reales de clientes.');
    expect(main.querySelector('.privacy-details')?.textContent).toContain(
      'No uses el tier gratuito con datos reales de clientes.',
    );
    // The settings status shows the masked key by design; the privacy pieces never do.
    expect(indicator.outerHTML).not.toContain('b7c9');
    expect(main.querySelector('.privacy-details')?.outerHTML).not.toContain('b7c9');
  });
});

describe('renderPrivacyDetails', () => {
  it('explains what "local" means and writes values as text', () => {
    const block = renderPrivacyDetails({ ...OLLAMA_LOCAL, model: '<img src=x onerror=alert(1)>' });

    expect(block.querySelector('img')).toBeNull();
    expect(block.textContent).toContain('<img src=x onerror=alert(1)>');
    expect(block.textContent).toContain('Conexión: localhost');
    expect(block.textContent).toContain(
      'si ese servidor reenvía los datos fuera, ATLAS no puede saberlo',
    );
  });
});
