import { t } from '../../i18n/index.js';
import {
  describeLlmPrivacy,
  type LlmPrivacyProduct,
  type LlmSettingsView,
} from '../../presentation/llm-settings.js';
import { fetchLlmSettings } from '../api/client.js';

/**
 * Privacy indicator: active provider and model, whether the endpoint is local, on the private
 * network or external, plus warnings. Built from GET /api/settings/llm, which never carries
 * the API key. All values are written with textContent.
 */

export const PRIVACY_INDICATOR_ID = 'llm-privacy-indicator';

function providerName(privacy: LlmPrivacyProduct): string {
  return privacy.provider !== undefined ? t(`settings.providers.${privacy.provider}`) : '';
}

export function privacyIndicatorText(privacy: LlmPrivacyProduct): string {
  if (!privacy.configured || privacy.location === undefined) {
    return t('privacy.notConfigured');
  }

  const location = t(`privacy.locations.${privacy.location}`);

  return privacy.model !== undefined
    ? t('privacy.indicator', { provider: providerName(privacy), model: privacy.model, location })
    : t('privacy.indicatorNoModel', { provider: providerName(privacy), location });
}

export function privacyWarningTexts(privacy: LlmPrivacyProduct): readonly string[] {
  if (!privacy.configured) {
    return [t('privacy.warnings.notConfigured')];
  }

  const host = privacy.host ?? '?';

  return privacy.warnings.map((warning) => t(`privacy.warnings.${warning}`, { host }));
}

/** Updates the header indicator in place (no-op when the shell is not mounted). */
export function updatePrivacyIndicator(view: LlmSettingsView | undefined): void {
  const indicator = document.getElementById(PRIVACY_INDICATOR_ID);

  if (indicator === null) {
    return;
  }

  if (view === undefined) {
    indicator.hidden = true;
    return;
  }

  const privacy = describeLlmPrivacy(view);

  indicator.hidden = false;
  indicator.textContent = privacyIndicatorText(privacy);
  indicator.title = privacyWarningTexts(privacy).join('\n');
  indicator.dataset.location = privacy.configured ? (privacy.location ?? 'external') : 'none';
}

/** Loads the active configuration once at startup; a failure just hides the indicator. */
export async function loadPrivacyIndicator(): Promise<void> {
  try {
    updatePrivacyIndicator(await fetchLlmSettings());
  } catch {
    updatePrivacyIndicator(undefined);
  }
}

/** Block for /configuracion: location, endpoint host and every warning. */
export function renderPrivacyDetails(view: LlmSettingsView): HTMLElement {
  const privacy = describeLlmPrivacy(view);
  const block = document.createElement('div');
  block.className = 'privacy-details';
  block.dataset.location = privacy.configured ? (privacy.location ?? 'external') : 'none';

  const title = document.createElement('h3');
  title.className = 'privacy-details__title';
  title.textContent = `${t('privacy.title')}: ${privacyIndicatorText(privacy)}`;
  block.append(title);

  if (privacy.host !== undefined) {
    const endpoint = document.createElement('p');
    endpoint.className = 'privacy-details__endpoint';
    endpoint.textContent = t('privacy.endpoint', { host: privacy.host });
    block.append(endpoint);
  }

  const list = document.createElement('ul');
  list.className = 'privacy-details__warnings';

  for (const text of privacyWarningTexts(privacy)) {
    const item = document.createElement('li');
    item.textContent = text;
    list.append(item);
  }

  block.append(list);
  return block;
}
