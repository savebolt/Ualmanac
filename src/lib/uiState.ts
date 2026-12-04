/**
 * Per-page view options.
 *
 * Scroll positions live in `nav`; this module covers the other half of "the app
 * remembers where I was": which filter, sort or search a page was left with.
 * Values are tiny JSON blobs in localStorage, keyed per page (and per course /
 * forum where the choice only makes sense in that context).
 *
 * Rules (see `Architecture/Page memory.md` in the vault):
 * - Every read is guarded; a hand-edited or outdated value falls back instead
 *   of putting the page into an impossible state.
 * - Keys come from `memoryKeys.ts`, never from a literal at the call site.
 * - A value equal to the default is removed, so visiting a page does not
 *   create keys the student never touched.
 * - Per-entity keys (`course.<id>.*`, `forum.<course>.<cmid>.*`) are capped at
 *   60 entities; the least recently written entity is evicted with its keys.
 * - Logout clears the whole `leads.ui.*` namespace via `clearUiState()`.
 */

const PREFIX = "leads.ui.";
const ENTITY_INDEX = "_entities";
const MAX_ENTITIES = 60;

type Guard<T> = (value: unknown) => value is T;

type EntityFamily = "course" | "forum";

type EntityIndex = Partial<Record<EntityFamily, string[]>>;

export function readUi<T>(key: string, fallback: T, guard?: Guard<T>): T {
  if (typeof localStorage === "undefined") return fallback;
  try {
    const raw = localStorage.getItem(PREFIX + key);
    if (raw === null) return fallback;
    const value = JSON.parse(raw) as unknown;
    if (guard && !guard(value)) return fallback;
    return value as T;
  } catch {
    return fallback;
  }
}

export function writeUi(key: string, value: unknown): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(PREFIX + key, JSON.stringify(value));
    touchEntity(key);
  } catch {
    /* storage full or disabled — the page still works, it just forgets */
  }
}

/** Drops a key; used when a value returns to its default. */
export function removeUi(key: string): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.removeItem(PREFIX + key);
  } catch {
    /* ignore */
  }
}

/**
 * Writer that treats the default as "nothing to remember".
 *
 * Pages wire it into an effect:
 *
 *     const persistFilter = uiWriter(keys.calendarFilter, "upcoming");
 *     $effect(() => persistFilter(filter));
 *
 * Returning to the default removes the key instead of storing the default, so
 * a page the student never configured leaves no trace behind.
 */
export function uiWriter<T>(key: string, fallback: T): (value: T) => void {
  return (value: T) => {
    if (sameValue(value, fallback)) removeUi(key);
    else writeUi(key, value);
  };
}

/** Removes every persisted view option. Settings live outside this namespace. */
export function clearUiState(): void {
  if (typeof localStorage === "undefined") return;
  try {
    const doomed: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key?.startsWith(PREFIX)) doomed.push(key);
    }
    for (const key of doomed) localStorage.removeItem(key);
  } catch {
    /* ignore */
  }
}

/* ------------------------------------------------------------ guard rails */

function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}

/** `course.11951.filter` → course / 11951; `forum.1.2.open` → forum / 1.2. */
function entityOf(key: string): { family: EntityFamily; id: string } | null {
  const course = /^course\.(\d+)\./.exec(key);
  if (course) return { family: "course", id: course[1] };

  const forum = /^forum\.(\d+)\.(\d+)\./.exec(key);
  if (forum) return { family: "forum", id: `${forum[1]}.${forum[2]}` };

  return null;
}

function readIndex(): EntityIndex {
  try {
    const raw = JSON.parse(localStorage.getItem(PREFIX + ENTITY_INDEX) ?? "null") as EntityIndex | null;
    return raw && typeof raw === "object" ? raw : {};
  } catch {
    return {};
  }
}

/**
 * Moves an entity to the end of its family and evicts the oldest one when the
 * cap is crossed. The index itself is written directly: going through
 * `writeUi` would recurse.
 */
function touchEntity(key: string): void {
  const entity = entityOf(key);
  if (!entity) return;

  const store = readIndex();
  const list = store[entity.family] ?? [];
  const next = list.filter((id) => id !== entity.id);
  next.push(entity.id);

  const evicted = next.length > MAX_ENTITIES ? next.splice(0, next.length - MAX_ENTITIES) : [];
  store[entity.family] = next;

  try {
    localStorage.setItem(PREFIX + ENTITY_INDEX, JSON.stringify(store));
    for (const id of evicted) removeEntityKeys(entity.family, id);
  } catch {
    /* ignore */
  }
}

function removeEntityKeys(family: EntityFamily, id: string): void {
  const prefix = `${PREFIX}${family}.${id}.`;
  try {
    const doomed: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key?.startsWith(prefix)) doomed.push(key);
    }
    for (const key of doomed) localStorage.removeItem(key);
  } catch {
    /* ignore */
  }
}

/* --------------------------------------------------------------- guards */

/** `readUi` guard for a closed set of strings. */
export function oneOf<T extends string>(...allowed: T[]): Guard<T> {
  return (value: unknown): value is T =>
    typeof value === "string" && (allowed as string[]).includes(value);
}

export function isBoolean(value: unknown): value is boolean {
  return typeof value === "boolean";
}

export function isString(value: unknown): value is string {
  return typeof value === "string";
}

/** An id that may be absent; `null` is the "nothing expanded" state. */
export function isNullableInt(value: unknown): value is number | null {
  return value === null || (typeof value === "number" && Number.isInteger(value));
}