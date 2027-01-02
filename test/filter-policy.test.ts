import { describe, expect, it } from "vitest";
import {
  checkWrite,
  isAllowedTool,
  parseRules,
  rulesText,
  type Rules,
} from "../src/filter/policy.js";

const rules: Rules = {
  allowedListIds: ["bereich-claude"],
  mainTags: ["dev", "Projekt", "Foto / Video"],
  extraTags: ["now", "skill"],
};
const neu = (attributes: object, rest: object = {}) => ({
  items: [{ type: "to-do", attributes: { title: "x", tags: ["dev"], ...attributes }, ...rest }],
});
const alt = (attributes: object) => ({
  items: [{ type: "to-do", operation: "update", id: "t1", attributes }],
});
const reasons = (args: unknown) => checkWrite(args, rules).reasons.join("\n");

describe("Regel 1: neue Todos nur im Eingang oder freigegebenen Bereich", () => {
  it("laesst Eingang und Freigabe durch", () => {
    expect(reasons(neu({}))).toBe("");
    expect(reasons(neu({ "list-id": "" }))).toBe("");
    expect(reasons(neu({ "list-id": "bereich-claude", when: "2027-01-04" }))).toBe("");
  });
  it("lehnt andere Listen, Ueberschriften und when im Eingang ab", () => {
    expect(reasons(neu({ "list-id": "marketing" }))).toMatch(/nur im Eingang/);
    expect(reasons(neu({ "list-id": ["bereich-claude"] }))).toMatch(/nur im Eingang/);
    expect(reasons(neu({ "heading-id": "h" }))).toMatch(/heading-id gesperrt/);
    expect(reasons(neu({ when: "2027-01-04" }))).toMatch(/kein Startdatum/);
  });
});

describe("Regel 2: keine Projekte, Bereiche, Tags", () => {
  it.each(["project", "area", "tag", "heading", "checklist-item", undefined])("%s", (type) => {
    for (const operation of ["create", "update"]) {
      expect(
        reasons({ items: [{ type, operation, id: "i", attributes: { title: "x" } }] })
      ).toMatch(/nur Todos erlaubt/);
    }
  });
});

describe("Regel 3: genau ein Haupt-Tag", () => {
  it("laesst Haupt-Tag mit Zusatz durch, ohne Gross/Klein", () => {
    expect(reasons(neu({ tags: ["DEV", "now"] }))).toBe("");
    expect(reasons(neu({ tags: ["foto / video"], "add-tags": ["skill"] }))).toBe("");
    expect(reasons(alt({ tags: ["Projekt"] }))).toBe("");
    expect(reasons(alt({ "add-tags": ["now"] }))).toBe("");
  });
  it("lehnt keinen, zwei, unbekannte und falsch geformte Tags ab", () => {
    expect(reasons(neu({ tags: undefined }))).toMatch(/gefunden: 0/);
    expect(reasons(neu({ tags: ["now"] }))).toMatch(/gefunden: 0/);
    expect(reasons(neu({ "add-tags": ["Projekt"] }))).toMatch(/gefunden: 2/);
    expect(reasons(neu({ tags: ["dev", "erfunden"] }))).toMatch(/Unbekannter Tag: erfunden/);
    expect(reasons(neu({ tags: "dev" }))).toMatch(/Listen von Texten/);
    expect(reasons(alt({ tags: [] }))).toMatch(/gefunden: 0/);
    expect(reasons(alt({ "add-tags": ["Projekt"] }))).toMatch(/add-tags nur/);
  });
});

describe("Regel 4: kein Irgendwann", () => {
  it.each(["someday", "Someday", " someday "])("%j", (when) => {
    expect(reasons(alt({ when }))).toMatch(/Irgendwann/);
    expect(reasons(neu({ when, "list-id": "bereich-claude" }))).toMatch(/Irgendwann/);
  });
});

describe("Regeln 5 bis 8: Bestehendes schuetzen", () => {
  it.each([
    ["title", "neu", /Titel/],
    ["notes", "neu", /nur ergaenzen/],
    ["checklist-items", [], /nur ergaenzen/],
    ["list-id", "bereich-claude", /Verschieben/],
    ["heading-id", "", /Verschieben/],
    ["completed", true, /Abhaken/],
    ["canceled", true, /Abbrechen/],
    ["trashed", true, /Papierkorb/],
    ["repeat", {}, /Wiederholungen/],
    ["spaeteres-feld", 1, /gesperrt/],
  ])("%s", (key, value, why) => {
    expect(reasons(alt({ [key]: value }))).toMatch(why);
  });
  it("laesst Ergaenzen durch", () => {
    const schritt = [{ type: "checklist-item", attributes: { title: "Schritt" } }];
    expect(reasons(alt({ "append-notes": "n", "append-checklist-items": schritt }))).toBe("");
  });
  it("lehnt Aendern und Abhaken ueber die Checkliste ab", () => {
    const update = [{ operation: "update", id: "c", attributes: { title: "x" } }];
    const fertig = [{ attributes: { title: "x", completed: true } }];
    expect(reasons(alt({ "append-checklist-items": update }))).toMatch(/nur neue/);
    expect(reasons(alt({ "append-checklist-items": fertig }))).toMatch(/nur neue/);
  });
  it("legt nichts Erledigtes neu an", () => {
    expect(reasons(neu({ completed: true }))).toMatch(/Abhaken/);
  });
  it("merkt sich Todos mit neuem Startdatum fuer die Eingangspruefung", () => {
    expect(checkWrite(alt({ when: "2027-01-04" }), rules).mustNotBeInInbox).toEqual(["t1"]);
  });
});

describe("Regel 9: Werkzeuge", () => {
  it("sperrt Loeschen, Einstellungen, Umsortieren und Unbekanntes", () => {
    for (const t of [
      "DeleteItems",
      "SetSettings",
      "DuplicateItems",
      "ReorderItems",
      "CreateNextCopiesOfRepeatingItems",
      "NeuesWerkzeug",
      undefined,
    ]) {
      expect(isAllowedTool(t)).toBe(false);
    }
    expect(isAllowedTool("FindItems")).toBe(true);
  });
});

describe("Regel 10: repeat gezielt fuer erlaubte Haupt-Tags bei create", () => {
  const taxRules: Rules = {
    allowedListIds: ["firma-id"],
    mainTags: ["dev", "Buchhaltung"],
    extraTags: ["now"],
    repeatAllowedMainTags: ["Buchhaltung"],
  };
  const rCheck = (args: unknown) => checkWrite(args, taxRules).reasons.join("\n");

  it("erlaubt repeat fuer neues Buchhaltung-Todo mit gueltiger Regel", () => {
    expect(
      rCheck({
        items: [
          {
            type: "to-do",
            attributes: {
              title: "LStA 2027-01",
              tags: ["Buchhaltung"],
              "list-id": "firma-id",
              when: "2027-02-03",
              deadline: "2027-02-10",
              repeat: { every: 1, unit: "month", on: [{ day: 10 }], "deadline-days": 7 },
            },
          },
        ],
      })
    ).toBe("");
  });

  it("sperrt repeat bei anderem Haupt-Tag, bei update, ohne Freigabe und bei ungueltiger Form", () => {
    expect(
      rCheck({
        items: [
          {
            type: "to-do",
            attributes: { title: "x", tags: ["dev"], repeat: { every: 1, unit: "month" } },
          },
        ],
      })
    ).toMatch(/repeat nur fuer neue Todos mit Haupt-Tag: Buchhaltung/);
    expect(
      rCheck({
        items: [
          {
            type: "to-do",
            operation: "update",
            id: "t1",
            attributes: { repeat: { every: 1, unit: "month" } },
          },
        ],
      })
    ).toMatch(/Wiederholungen/);
    expect(
      reasons(neu({ repeat: { every: 1, unit: "month" } }))
    ).toMatch(/repeat gesperrt/);
    expect(
      rCheck({
        items: [
          {
            type: "to-do",
            attributes: { title: "x", tags: ["Buchhaltung"], repeat: { every: 0, unit: "month" } },
          },
        ],
      })
    ).toMatch(/every >= 1/);
  });

  it("parseRules und rulesText unterstuetzen repeatAllowedMainTags optional", () => {
    expect(parseRules(JSON.stringify(taxRules))).toEqual(taxRules);
    expect(rulesText(taxRules)).toContain("Wiederholungen (repeat) nur bei neuen Todos");
    expect(() =>
      parseRules(JSON.stringify({ ...taxRules, repeatAllowedMainTags: "Buchhaltung" }))
    ).toThrow();
  });
});

describe("Form der Anfrage", () => {
  it("lehnt ab, was nicht passt", () => {
    for (const args of [
      undefined,
      {},
      { items: [] },
      { items: [null] },
      { items: [{ type: "to-do" }] },
    ]) {
      expect(reasons(args)).not.toBe("");
    }
    expect(reasons({ ...neu({}), neu: 1 })).toMatch(/Unbekanntes Argument/);
    expect(reasons(neu({}, { extra: 1 }))).toMatch(/unbekanntes Feld/);
    expect(reasons(neu({}, { operation: "delete" }))).toMatch(/operation/);
  });
  it("ein Verstoss sperrt den ganzen Aufruf", () => {
    expect(reasons({ items: [...neu({}).items, ...alt({ title: "x" }).items] })).toMatch(
      /^Eintrag 2/
    );
  });
});

describe("Regeldatei", () => {
  it("nimmt nur vollstaendige Dateien", () => {
    expect(parseRules(JSON.stringify(rules))).toEqual(rules);
    for (const bad of ["{}", "[]", "x", JSON.stringify({ ...rules, mainTags: [] })]) {
      expect(() => parseRules(bad)).toThrow();
    }
  });
  it("nennt Tags und Listen im Regeltext", () => {
    expect(rulesText(rules)).toContain("bereich-claude");
    expect(rulesText({ ...rules, allowedListIds: [] })).toContain("ohne when");
  });
});
