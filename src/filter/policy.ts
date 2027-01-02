// Regelpruefung des Things-Filters. Reine Funktionen, kein Prozess, kein I/O.
// Grundsatz: Erlaubt ist nur, was hier ausdruecklich steht. Neue Werkzeuge und
// Felder einer spaeteren Things-Version bleiben gesperrt, bis sie eingetragen sind.

export interface Rules {
  /** IDs von Bereichen oder Projekten, in denen neue Todos ausser im Eingang entstehen duerfen. */
  allowedListIds: string[];
  /** Genau einer davon je Todo. */
  mainTags: string[];
  /** Duerfen zusaetzlich zum Haupt-Tag stehen. */
  extraTags: string[];
  /** Haupt-Tags, fuer die neue Todos mit repeat angelegt werden duerfen (z. B. Buchhaltung). */
  repeatAllowedMainTags?: string[];
}

export interface Verdict {
  /** Leer heisst: erlaubt. */
  reasons: string[];
  /** Bestehende Todos, die nicht im Eingang liegen duerfen, damit der Aufruf erlaubt ist. */
  mustNotBeInInbox: string[];
}

export const READ_TOOLS = [
  "FindItems",
  "GetListContents",
  "GetWindowContents",
  "GetWindows",
  "ScreenshotWindow",
  "GetSettings",
  "GetThingsCloudStatus",
  "GetAppInfo",
];
export const UI_TOOLS = [
  "ShowList",
  "RevealItems",
  "SetSelection",
  "ExpandTodo",
  "CollapseTodo",
  "SetSidebarCollapsed",
  "OpenWindow",
  "CloseWindows",
  "SetWindowFrame",
];
export const WRITE_TOOL = "CreateOrUpdateItems";

const ALLOWED_TOOLS = new Set([...READ_TOOLS, ...UI_TOOLS, WRITE_TOOL]);

export function isAllowedTool(name: unknown): boolean {
  return typeof name === "string" && ALLOWED_TOOLS.has(name);
}

const SHARED_ATTRIBUTES = [
  "append-notes",
  "prepend-notes",
  "append-checklist-items",
  "prepend-checklist-items",
  "when",
  "deadline",
  "tags",
  "add-tags",
  "new-in-today",
];
const CREATE_ATTRIBUTES = new Set([
  ...SHARED_ATTRIBUTES,
  "title",
  "notes",
  "checklist-items",
  "list-id",
  "repeat",
]);
const UPDATE_ATTRIBUTES = new Set(SHARED_ATTRIBUTES);
const CHECKLIST_KEYS = ["checklist-items", "append-checklist-items", "prepend-checklist-items"];

const WHY: Record<string, string> = {
  title: "Titel bestehender Todos bleiben unveraendert",
  notes: "Notizen nur ergaenzen: append-notes oder prepend-notes",
  "checklist-items": "Checklisten nur ergaenzen: append- oder prepend-checklist-items",
  "list-id": "Verschieben macht Marco selbst",
  "heading-id": "Verschieben macht Marco selbst",
  completed: "Abhaken nur durch Marco",
  canceled: "Abbrechen nur durch Marco",
  "completion-date": "Abhaken nur durch Marco",
  trashed: "Loeschen und Papierkorb sind gesperrt",
  repeat: "Wiederholungen legt Marco selbst an",
};

type Obj = Record<string, unknown>;

function isObj(v: unknown): v is Obj {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

const norm = (s: string) => s.normalize("NFC").trim().toLowerCase();

function tagList(v: unknown): string[] | null {
  if (v === undefined) return [];
  if (!Array.isArray(v) || !v.every((t) => typeof t === "string")) return null;
  return v.map(norm);
}

function unknownKeys(obj: Obj, allowed: string[]): string[] {
  return Object.keys(obj).filter((k) => !allowed.includes(k));
}

function checkFullTags(tags: string[], rules: Rules): string[] {
  const main = new Set(rules.mainTags.map(norm));
  const extra = new Set(rules.extraTags.map(norm));
  const unique = [...new Set(tags)];
  const reasons: string[] = [];
  const unknown = unique.filter((t) => !main.has(t) && !extra.has(t));
  if (unknown.length) reasons.push(`Unbekannter Tag: ${unknown.join(", ")}`);
  const count = unique.filter((t) => main.has(t)).length;
  if (count !== 1) {
    reasons.push(
      `Genau ein Haupt-Tag noetig, gefunden: ${count}. Moeglich: ${rules.mainTags.join(", ")}`
    );
  }
  return reasons;
}

function checkChecklist(key: string, value: unknown): string[] {
  if (!Array.isArray(value)) return [`${key} muss eine Liste sein`];
  const reasons: string[] = [];
  for (const entry of value) {
    const ok =
      isObj(entry) &&
      unknownKeys(entry, ["type", "operation", "id", "attributes"]).length === 0 &&
      (entry.operation === undefined || entry.operation === "create") &&
      isObj(entry.attributes) &&
      unknownKeys(entry.attributes, ["title"]).length === 0;
    if (!ok) reasons.push(`${key}: nur neue, offene Schritte mit title erlaubt`);
  }
  return [...new Set(reasons)];
}

const REPEAT_UNITS = new Set(["day", "week", "month", "year"]);

function checkRepeat(value: unknown, tags: string[], rules: Rules): string[] {
  const allowed = (rules.repeatAllowedMainTags ?? []).map(norm);
  if (allowed.length === 0) {
    return ["repeat gesperrt: Wiederholungen legt Marco selbst an"];
  }
  const hasAllowedMainTag = tags.some((t) => allowed.includes(norm(t)));
  if (!hasAllowedMainTag) {
    return [
      `repeat nur fuer neue Todos mit Haupt-Tag: ${(rules.repeatAllowedMainTags ?? []).join(", ")}`,
    ];
  }
  if (
    !isObj(value) ||
    typeof value.every !== "number" ||
    !Number.isInteger(value.every) ||
    value.every < 1 ||
    typeof value.unit !== "string" ||
    !REPEAT_UNITS.has(value.unit)
  ) {
    return ["repeat muss ein Objekt mit ganzzahligem every >= 1 und gueltigem unit sein"];
  }
  return [];
}

function checkWhen(value: unknown): string[] {
  if (typeof value !== "string") return ["when muss ein Text sein"];
  return norm(value).startsWith("someday") ? ["Irgendwann (someday) setzt nur Marco"] : [];
}

function checkTodo(item: Obj, rules: Rules): Verdict {
  const reasons: string[] = [];
  const mustNotBeInInbox: string[] = [];
  const op = item.operation ?? "create";
  if (op !== "create" && op !== "update") {
    return { reasons: ["Unbekannte operation"], mustNotBeInInbox };
  }
  const attrs = item.attributes;
  if (!isObj(attrs)) return { reasons: ["attributes fehlt"], mustNotBeInInbox };
  const create = op === "create";

  for (const key of Object.keys(attrs)) {
    if (!(create ? CREATE_ATTRIBUTES : UPDATE_ATTRIBUTES).has(key)) {
      reasons.push(`${key} gesperrt${WHY[key] ? `: ${WHY[key]}` : ""}`);
    }
  }
  if (attrs.when !== undefined) reasons.push(...checkWhen(attrs.when));
  for (const key of CHECKLIST_KEYS) {
    if (attrs[key] !== undefined) reasons.push(...checkChecklist(key, attrs[key]));
  }

  const tags = tagList(attrs.tags);
  const addTags = tagList(attrs["add-tags"]);
  if (tags === null || addTags === null) {
    reasons.push("tags und add-tags muessen Listen von Texten sein");
  } else if (create || attrs.tags !== undefined) {
    reasons.push(...checkFullTags([...tags, ...addTags], rules));
  } else {
    const extra = rules.extraTags.map(norm);
    if (addTags.some((t) => !extra.includes(t))) {
      reasons.push(`add-tags nur fuer ${rules.extraTags.join(", ")}. Haupt-Tag ueber tags setzen`);
    }
  }

  if (create && attrs.repeat !== undefined) {
    const effectiveTags = [...(tags ?? []), ...(addTags ?? [])];
    reasons.push(...checkRepeat(attrs.repeat, effectiveTags, rules));
  }
  if (create) {
    if (typeof attrs.title !== "string" || !attrs.title.trim()) reasons.push("title fehlt");
    const list = attrs["list-id"];
    const inList = list !== undefined && list !== "";
    if (inList && !(typeof list === "string" && rules.allowedListIds.includes(list))) {
      reasons.push("Neue Todos nur im Eingang oder in einem freigegebenen Bereich");
    }
    // Ohne Liste legt Things ein Todo mit when nicht in den Eingang, sondern nach Heute oder Geplant.
    if (!inList && attrs.when !== undefined) {
      reasons.push("Im Eingang gibt es kein Startdatum: when weglassen");
    }
  } else if (typeof item.id !== "string" || !item.id) {
    reasons.push("id fehlt");
  } else if (attrs.when !== undefined) {
    mustNotBeInInbox.push(item.id);
  }
  return { reasons, mustNotBeInInbox };
}

/** Prueft die Argumente von CreateOrUpdateItems. */
export function checkWrite(args: unknown, rules: Rules): Verdict {
  const out: Verdict = { reasons: [], mustNotBeInInbox: [] };
  if (!isObj(args) || !Array.isArray(args.items) || args.items.length === 0) {
    out.reasons.push("items fehlt");
    return out;
  }
  const extraArgs = unknownKeys(args, ["items", "dryRun"]);
  if (extraArgs.length) out.reasons.push(`Unbekanntes Argument: ${extraArgs.join(", ")}`);

  args.items.forEach((item: unknown, i: number) => {
    const at = `Eintrag ${i + 1}: `;
    if (!isObj(item)) {
      out.reasons.push(`${at}kein Objekt`);
      return;
    }
    if (item.type !== "to-do") {
      out.reasons.push(`${at}nur Todos erlaubt. Projekte, Bereiche und Tags nur durch Marco`);
      return;
    }
    const extra = unknownKeys(item, ["type", "operation", "id", "attributes"]);
    if (extra.length) out.reasons.push(`${at}unbekanntes Feld ${extra.join(", ")}`);
    const v = checkTodo(item, rules);
    out.reasons.push(...v.reasons.map((r) => at + r));
    out.mustNotBeInInbox.push(...v.mustNotBeInInbox);
  });
  return out;
}

/** Liest die Regeldatei. Wirft bei allem, was nicht genau passt: ohne Regeln kein Start. */
export function parseRules(text: string): Rules {
  const raw: unknown = JSON.parse(text);
  if (!isObj(raw)) throw new Error("Regeldatei ist kein Objekt");
  const list = (key: string): string[] => {
    const v = raw[key];
    if (!Array.isArray(v) || !v.every((t) => typeof t === "string" && t.trim())) {
      throw new Error(`${key} muss eine Liste von Texten sein`);
    }
    return v as string[];
  };
  const optionalList = (key: string): string[] | undefined => {
    const v = raw[key];
    if (v === undefined) return undefined;
    if (!Array.isArray(v) || !v.every((t) => typeof t === "string" && t.trim())) {
      throw new Error(`${key} muss eine Liste von Texten sein`);
    }
    return v as string[];
  };
  const repeatAllowedMainTags = optionalList("repeatAllowedMainTags");
  const rules: Rules = {
    allowedListIds: list("allowedListIds"),
    mainTags: list("mainTags"),
    extraTags: list("extraTags"),
    ...(repeatAllowedMainTags !== undefined ? { repeatAllowedMainTags } : {}),
  };
  if (!rules.mainTags.length) throw new Error("mainTags ist leer");
  return rules;
}

export function rulesText(rules: Rules): string {
  const where = rules.allowedListIds.length
    ? `im Eingang oder in diesen Listen (list-id): ${rules.allowedListIds.join(", ")}`
    : "im Eingang (ohne list-id und ohne when)";
  const repeatLine = rules.repeatAllowedMainTags?.length
    ? `- Wiederholungen (repeat) nur bei neuen Todos mit Haupt-Tag: ${rules.repeatAllowedMainTags.join(", ")}. Bestehende Todos nie nachtraeglich auf repeat stellen, nichts loeschen.`
    : "- Keine Wiederholungen (repeat) setzen.";
  return [
    "# Things-Filter",
    "",
    "Ein Filter prueft jeden Schreibzugriff und lehnt Verstoesse mit Begruendung ab. Er geht allen anderen Sortierregeln vor. Eine Ablehnung nicht umgehen, auch nicht ueber ein anderes Things-Werkzeug, sondern Marco fragen.",
    "",
    `- Neue Todos nur ${where}.`,
    `- Genau ein Haupt-Tag: ${rules.mainTags.join(", ")}. Zusaetzlich erlaubt: ${rules.extraTags.join(", ")}.`,
    "- Bestehende Todos: Notizen und Checkliste nur ergaenzen, Titel nicht aendern, nicht verschieben, nicht abhaken.",
    repeatLine,
    "- Kein someday. Startdatum nur bei Todos, die nicht mehr im Eingang liegen.",
    "- Keine Projekte, Ueberschriften, Bereiche oder Tags anlegen oder aendern. Nichts loeschen.",
  ].join("\n");
}
