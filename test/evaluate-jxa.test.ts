import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import path from "path";
import vm from "vm";

// scripts/things-evaluate-url.jxa ohne Things: das Skript laeuft in einem
// Node-Kontext, Application ist eine Attrappe. Die Attrappe bildet das
// Verhalten von Things 3 nach, gemessen 2026-12-04 (things-mcp#10):
// eine einzelne Referenz wie item.project() hat length als Funktion, der
// Aufruf wirft "Can't convert types".

const source = readFileSync(path.resolve(__dirname, "../scripts/things-evaluate-url.jxa"), "utf8")
  // Shebang-Zeile ist in JXA erlaubt, in vm nicht.
  .replace(/^#!.*\n/, "");

const cantConvert = () => {
  throw new Error("Can't convert types.");
};

// Einzelne Referenz: Funktion (wie ein JXA-Objekt-Specifier) mit Methoden.
function reference(id: string, name: string) {
  const ref = () => ref;
  // name und length sind an Funktionen schreibgeschuetzt: defineProperty statt Zuweisung.
  Object.defineProperty(ref, "id", { value: () => id });
  Object.defineProperty(ref, "name", { value: () => name });
  Object.defineProperty(ref, "length", { value: cantConvert });
  return ref;
}

function todoInProject() {
  return {
    id: () => "T1",
    name: () => "Probe",
    status: () => "open",
    notes: () => "",
    // Things kennt activationDate und dueDate, startDate und deadline werfen.
    activationDate: () => new Date("2026-12-14T23:00:00.000Z"),
    dueDate: () => null,
    startDate: cantConvert,
    deadline: cantConvert,
    completionDate: () => null,
    tagNames: () => "",
    project: () => reference("P1", "infra"),
    area: () => null,
    checklistItems: cantConvert,
  };
}

function collection(items: unknown[], logbook: Record<string, unknown> = {}) {
  return {
    whose: () => () => items,
    // byId wie in Things: findet auch Eintraege aus dem Logbuch, id() wirft bei unbekannter ID.
    byId: (id: string) => logbook[id] ?? { id: cantConvert },
  };
}

function evaluate(arg: string, things: Record<string, unknown>): Record<string, unknown> {
  const context = {
    Application: () => things,
    console: { log: () => undefined },
    argv: [arg],
  };
  const out = vm.runInNewContext(`${source}\nrun(argv);`, context) as string;
  return JSON.parse(out);
}

const empty = collection([]);

describe("scripts/things-evaluate-url.jxa", () => {
  it("findet ein Todo in einem Projekt und nennt das Projekt (things-mcp#10)", () => {
    const result = evaluate("T1", {
      toDos: collection([todoInProject()]),
      projects: empty,
      areas: empty,
      tags: empty,
    });
    expect(result.error).toBeUndefined();
    expect(result.type).toBe("to-do");
    expect(result.id).toBe("T1");
    expect(result.status).toBe("open");
    expect(result.project).toEqual({ id: "P1", title: "infra" });
    expect(result.area).toBeNull();
    expect(result.when).toBe("2026-12-14T23:00:00.000Z");
    expect(result.deadline).toBeNull();
  });

  it("trennt tagNames am Komma statt in einzelne Zeichen", () => {
    const mitTags = { ...todoInProject(), tagNames: () => "Projekt, now" };
    const ohneTags = evaluate("T1", {
      toDos: collection([todoInProject()]),
      projects: empty,
      areas: empty,
      tags: empty,
    });
    const result = evaluate("T1", {
      toDos: collection([mitTags]),
      projects: empty,
      areas: empty,
      tags: empty,
    });
    expect(result.tags).toEqual(["Projekt", "now"]);
    expect(ohneTags.tags).toEqual([]);
  });

  it("nimmt die ID auch aus einer things:///show-URL", () => {
    const result = evaluate("things:///show?id=T1", {
      toDos: collection([todoInProject()]),
      projects: empty,
      areas: empty,
      tags: empty,
    });
    expect(result.id).toBe("T1");
  });

  it("meldet einen Fehler beim Aufbereiten als render_failed, nicht als not_found", () => {
    const kaputt = { ...todoInProject(), id: cantConvert };
    const result = evaluate("T1", {
      toDos: collection([kaputt]),
      projects: empty,
      areas: empty,
      tags: empty,
    });
    expect(result.error).toBe("render_failed");
    expect(result.id).toBe("T1");
    expect(String(result.message)).toContain("convert");
  });

  it("findet ein erledigtes Todo aus dem Logbuch ueber byId", () => {
    const erledigt = { ...todoInProject(), status: () => "completed" };
    const result = evaluate("T1", {
      toDos: collection([], { T1: erledigt }),
      projects: empty,
      areas: empty,
      tags: empty,
    });
    expect(result.error).toBeUndefined();
    expect(result.status).toBe("completed");
    expect(result.project).toEqual({ id: "P1", title: "infra" });
  });

  it("liefert eine Projekt-ID als Projekt, auch wenn toDos.byId sie kennt", () => {
    const projekt = { id: () => "P1", name: () => "infra", status: () => "open", area: () => null };
    const result = evaluate("P1", {
      toDos: collection([], { P1: projekt }),
      projects: collection([], { P1: projekt }),
      areas: empty,
      tags: empty,
    });
    expect(result.error).toBeUndefined();
    expect(result.type).toBe("project");
    expect(result.id).toBe("P1");
  });

  it("meldet not_found nur, wenn keine Sammlung einen Treffer hat", () => {
    const result = evaluate("X9", { toDos: empty, projects: empty, areas: empty, tags: empty });
    expect(result).toEqual({ error: "not_found", id: "X9" });
  });
});
