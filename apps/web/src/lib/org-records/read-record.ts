/**
 * Read-only helpers over memory records returned by the public @atlas/sdk API.
 * Org records are stored as serialized JSON ({"entityId":…,"recordType":…,…}) inside the
 * record content; snippets of them may arrive truncated, so fields are read with regexes.
 */

export interface StoredRecord {
  readonly id: string;
  readonly type: string;
  readonly content: unknown;
  readonly metadata: Readonly<Record<string, unknown>>;
  readonly timestamp?: string;
}

export function recordText(record: StoredRecord): string {
  if (typeof record.content === 'string') {
    return record.content;
  }

  const text = (record.content as { text?: unknown } | null)?.text;

  return typeof text === 'string' ? text : JSON.stringify(record.content ?? '');
}

export function recordEntityId(record: StoredRecord): string {
  const value = record.metadata.entityId;

  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : record.id;
}

/** Reads a string field from (possibly truncated) serialized JSON. */
export function readStringField(text: string, name: string): string | undefined {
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

export function readNumberField(text: string, name: string): number | undefined {
  const match = new RegExp(`"${name}":(-?\\d+(?:\\.\\d+)?)`).exec(text);

  return match?.[1] !== undefined ? Number.parseFloat(match[1]) : undefined;
}

/** Latest record per entityId (same rule as the SDK: later timestamp wins). */
export function latestByEntityId(records: readonly StoredRecord[]): readonly StoredRecord[] {
  const latest = new Map<string, StoredRecord>();

  for (const record of records) {
    const key = recordEntityId(record);
    const existing = latest.get(key);

    if (
      existing === undefined ||
      (record.timestamp ?? '').localeCompare(existing.timestamp ?? '') > 0
    ) {
      latest.set(key, record);
    }
  }

  return Object.freeze([...latest.values()]);
}
