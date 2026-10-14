/**
 * Shared (browser + server) shapes for the LLM settings page.
 * Never carries the API key: only whether one exists and a masked hint.
 */

export const LLM_PROVIDER_KINDS = ['anthropic', 'gemini', 'ollama', 'openai-compatible'] as const;

export type LlmProviderKind = (typeof LLM_PROVIDER_KINDS)[number];

export type LlmSdkProviderId = 'anthropic' | 'openai-compatible';

export const LLM_DEFAULT_BASE_URLS: Readonly<Partial<Record<LlmProviderKind, string>>> =
  Object.freeze({
    gemini: 'https://generativelanguage.googleapis.com/v1beta/openai/',
    ollama: 'http://localhost:11434/v1',
  });

export function isLlmProviderKind(value: unknown): value is LlmProviderKind {
  return typeof value === 'string' && (LLM_PROVIDER_KINDS as readonly string[]).includes(value);
}

export function sdkProviderIdFor(kind: LlmProviderKind): LlmSdkProviderId {
  return kind === 'anthropic' ? 'anthropic' : 'openai-compatible';
}

export function providerUsesBaseUrl(kind: LlmProviderKind): boolean {
  return kind !== 'anthropic';
}

export function providerRequiresApiKey(kind: LlmProviderKind): boolean {
  return kind !== 'ollama';
}

export type LlmSettingsSource = 'saved' | 'env' | 'none';

export interface LlmSettingsView {
  readonly source: LlmSettingsSource;
  readonly configured: boolean;
  readonly provider?: LlmProviderKind;
  readonly baseUrl?: string;
  readonly model?: string;
  readonly hasApiKey: boolean;
  /** e.g. "…a3f2"; "…" alone when the key is too short to reveal any of it. */
  readonly apiKeyMasked?: string;
}

export interface LlmSettingsInput {
  readonly provider: LlmProviderKind;
  readonly model: string;
  readonly baseUrl?: string;
  /** Empty/omitted means "keep the stored key" (only for the same provider and base URL). */
  readonly apiKey?: string;
}

export type LlmConnectionTestCode =
  | 'ok'
  | 'bad_request'
  | 'unauthorized'
  | 'forbidden'
  | 'not_found'
  | 'rate_limited'
  | 'unavailable'
  | 'http_error'
  | 'network'
  | 'timeout'
  | 'invalid';

export interface LlmConnectionTestResult {
  readonly ok: boolean;
  readonly code: LlmConnectionTestCode;
  readonly message: string;
  readonly status?: number;
  readonly latencyMs?: number;
}

/** Where the configured model runs, from ATLAS' point of view (it cannot see further). */
export type LlmEndpointLocation = 'local' | 'private' | 'external';

export type LlmPrivacyWarning = 'external' | 'freeTierUnknown' | 'local' | 'private';

export interface LlmPrivacyProduct {
  readonly configured: boolean;
  readonly provider?: LlmProviderKind;
  readonly model?: string;
  readonly host?: string;
  readonly location?: LlmEndpointLocation;
  readonly warnings: readonly LlmPrivacyWarning[];
}

/** Hosts the providers use when no base URL is set (anthropic SDK default, @atlas/llm default). */
const IMPLICIT_HOSTS: Readonly<Partial<Record<LlmProviderKind, string>>> = Object.freeze({
  anthropic: 'api.anthropic.com',
  'openai-compatible': 'dashscope.aliyuncs.com',
});

function endpointHost(view: LlmSettingsView): string | undefined {
  if (view.baseUrl !== undefined) {
    try {
      return new URL(view.baseUrl).hostname.toLowerCase();
    } catch {
      return undefined;
    }
  }

  const kind = view.provider ?? 'anthropic';
  const implicit = IMPLICIT_HOSTS[kind] ?? LLM_DEFAULT_BASE_URLS[kind];

  if (implicit === undefined) {
    return undefined;
  }

  return implicit.includes('://') ? new URL(implicit).hostname.toLowerCase() : implicit;
}

export function classifyLlmHost(host: string): LlmEndpointLocation {
  const bare = host.replace(/^\[|\]$/g, '');

  if (
    bare === 'localhost' ||
    bare.endsWith('.localhost') ||
    bare === '::1' ||
    /^127\.\d+\.\d+\.\d+$/.test(bare)
  ) {
    return 'local';
  }

  if (
    /^10\.\d+\.\d+\.\d+$/.test(bare) ||
    /^192\.168\.\d+\.\d+$/.test(bare) ||
    /^172\.(1[6-9]|2\d|3[01])\.\d+\.\d+$/.test(bare) ||
    bare.endsWith('.local')
  ) {
    return 'private';
  }

  return 'external';
}

/** Privacy summary of the active LLM configuration. Never includes the key. */
export function describeLlmPrivacy(view: LlmSettingsView): LlmPrivacyProduct {
  if (!view.configured) {
    return Object.freeze({ configured: false, warnings: Object.freeze([]) });
  }

  const provider = view.provider ?? 'anthropic';
  const host = endpointHost(view);
  const location = host !== undefined ? classifyLlmHost(host) : 'external';
  const warnings: LlmPrivacyWarning[] = [location];

  if (provider === 'gemini' || host === 'generativelanguage.googleapis.com') {
    warnings.push('freeTierUnknown');
  }

  return Object.freeze({
    configured: true,
    provider,
    ...(view.model !== undefined ? { model: view.model } : {}),
    ...(host !== undefined ? { host } : {}),
    location,
    warnings: Object.freeze(warnings),
  });
}
