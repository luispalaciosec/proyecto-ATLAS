import { t } from '../../i18n/index.js';
import type { ChatSourceProduct, ChatSourcesProduct } from '../../presentation/chat-sources.js';

/**
 * "Fuentes" under an assistant answer. Every value comes from stored records or file names,
 * so it is written with textContent only (never innerHTML).
 */

function renderSourceItem(source: ChatSourceProduct): HTMLLIElement {
  const item = document.createElement('li');
  item.className = 'message-sources__item';

  const kind = document.createElement('span');
  kind.className = 'message-sources__kind';
  kind.textContent = t(`sources.kinds.${source.kind}`);

  const label = document.createElement('span');
  label.className = 'message-sources__label';
  label.textContent = source.label;

  item.append(kind, label);

  if (source.detail !== undefined) {
    const detail = document.createElement('span');
    detail.className = 'message-sources__detail';
    detail.textContent = source.detail;
    item.append(detail);
  }

  if (source.written === true) {
    const written = document.createElement('span');
    written.className = 'message-sources__written';
    written.textContent = t('sources.written');
    item.append(written);
  }

  const id = document.createElement('code');
  id.className = 'message-sources__id';
  id.textContent = source.id;
  item.append(id);

  return item;
}

function renderGroup(
  title: string,
  sources: readonly ChatSourceProduct[],
  note?: string,
): HTMLElement {
  const group = document.createElement('section');
  group.className = 'message-sources__group';

  const heading = document.createElement('h4');
  heading.className = 'message-sources__group-title';
  heading.textContent = title;
  group.append(heading);

  if (note !== undefined) {
    const hint = document.createElement('p');
    hint.className = 'message-sources__note';
    hint.textContent = note;
    group.append(hint);
  }

  const list = document.createElement('ul');
  list.className = 'message-sources__list';
  list.append(...sources.map(renderSourceItem));
  group.append(list);

  return group;
}

export function renderChatSources(sources: ChatSourcesProduct): HTMLDetailsElement {
  const details = document.createElement('details');
  details.className = 'message-sources';

  const summary = document.createElement('summary');
  summary.className = 'message-sources__summary';
  summary.textContent = t('sources.title', {
    count: sources.tools.length + sources.context.length,
  });
  details.append(summary);

  if (sources.tools.length > 0) {
    details.append(renderGroup(t('sources.toolsTitle'), sources.tools));
  }

  if (sources.context.length > 0) {
    details.append(
      renderGroup(t('sources.contextTitle'), sources.context, t('sources.contextNote')),
    );
  }

  return details;
}
