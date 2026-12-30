import { spawn, spawnSync } from "child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join, resolve } from "path";
import { createInterface } from "readline";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Ende-zu-Ende gegen dist/filter/index.js mit einem Ersatz fuer thingscli.
const filter = resolve("dist/filter/index.js");
const dir = mkdtempSync(join(tmpdir(), "things-filter-"));
const rulesFile = join(dir, "regeln.json");
const logFile = join(dir, "log", "filter.jsonl");
const env = {
  ...process.env,
  THINGS_FILTER_RULES: rulesFile,
  THINGS_FILTER_LOG: logFile,
  THINGS_FILTER_UPSTREAM: resolve("test/helpers/fake-thingscli.mjs"),
  THINGS_MCP_INSTRUCTIONS: "",
};

interface Reply {
  id: unknown;
  error?: { message: string };
  result?: {
    isError?: boolean;
    instructions?: string;
    tools?: { name: string }[];
    content?: { text: string }[];
  };
}

let proc: ReturnType<typeof spawn>;
const waiting: ((r: Reply) => void)[] = [];
const raw = (line: string) =>
  new Promise<Reply>((res) => {
    waiting.push(res);
    proc.stdin!.write(line + "\n");
  });
let n = 0;
const rpc = (method: string, params: object = {}) =>
  raw(JSON.stringify({ jsonrpc: "2.0", id: ++n, method, params }));
const write = (item: object) =>
  rpc("tools/call", { name: "CreateOrUpdateItems", arguments: { items: [item] } });
const textOf = (r: Reply) => r.result?.content?.[0].text ?? "";

beforeAll(() => {
  writeFileSync(
    rulesFile,
    JSON.stringify({ allowedListIds: [], mainTags: ["dev"], extraTags: ["now"] })
  );
  proc = spawn(process.execPath, [filter], { env, stdio: ["pipe", "pipe", "inherit"] });
  createInterface({ input: proc.stdout! }).on("line", (l) => waiting.shift()?.(JSON.parse(l)));
});
afterAll(() => {
  proc.kill();
  rmSync(dir, { recursive: true, force: true });
});

describe("Things-Filter ueber stdio", () => {
  it("stellt die Regeln vor die Hinweise des Originals", async () => {
    const r = await rpc("initialize", { protocolVersion: "2025-06-18" });
    expect(r.result?.instructions).toMatch(/^# Things-Filter[\s\S]*ORIGINAL$/);
  });
  it("blendet gesperrte und unbekannte Werkzeuge aus", async () => {
    const r = await rpc("tools/list");
    expect(r.result?.tools?.map((t) => t.name)).toEqual(["FindItems", "CreateOrUpdateItems"]);
  });
  it("sperrt ausgeblendete Werkzeuge auch beim direkten Aufruf", async () => {
    const r = await rpc("tools/call", { name: "DeleteItems", arguments: { items: [] } });
    expect(r.result?.isError).toBe(true);
    expect(textOf(r)).toContain("DeleteItems ist gesperrt");
  });
  it("reicht erlaubtes Schreiben durch und lehnt Verstoesse ab", async () => {
    const ok = await write({ type: "to-do", attributes: { title: "GEHEIM", tags: ["dev"] } });
    expect(textOf(ok)).toContain("angekommen");
    const no = await write({
      type: "to-do",
      attributes: { title: "x", tags: ["dev"], "list-id": "p" },
    });
    expect(no.result?.isError).toBe(true);
    expect(textOf(no)).not.toContain("angekommen");
  });
  it("prueft bei when, ob das Todo im Eingang liegt", async () => {
    const mit = (id: string) =>
      write({ type: "to-do", operation: "update", id, attributes: { when: "2027-01-04" } });
    expect(textOf(await mit("im-projekt"))).toContain("angekommen");
    expect(textOf(await mit("im-eingang"))).toContain("liegt im Eingang");
    expect(textOf(await mit("gibt-es-nicht"))).toContain("nicht pruefbar");
  });
  it("leitet bei doppelten Schluesseln nur das Gepruefte weiter", async () => {
    const r = await raw(
      '{"jsonrpc":"2.0","id":"dup","method":"tools/call","params":{"name":"DeleteItems","name":"FindItems","arguments":{}}}'
    );
    expect(textOf(r)).toBe('{"items":[]}');
  });
  it("lehnt Sammelanfragen, fremde Methoden und eigene ids ab", async () => {
    expect((await raw('[{"jsonrpc":"2.0","id":1,"method":"tools/list"}]')).error).toBeDefined();
    expect((await rpc("resources/list")).error?.message).toBe("Method not found");
    const own = '{"jsonrpc":"2.0","id":"things-filter:1","method":"tools/list"}';
    expect((await raw(own)).error?.message).toBe("Ungueltige id");
  });
  it("protokolliert ohne Titel und Notizen", () => {
    const log = readFileSync(logFile, "utf8");
    expect(log).not.toContain("GEHEIM");
    const lines = log
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(lines.some((l) => l.allowed)).toBe(true);
    expect(lines.some((l) => !l.allowed && l.tool === "DeleteItems")).toBe(true);
  });
  it("startet nicht ohne gueltige Regeln", () => {
    for (const file of ["", join(dir, "fehlt.json")]) {
      const r = spawnSync(process.execPath, [filter], {
        env: { ...env, THINGS_FILTER_RULES: file },
        input: "",
        timeout: 10000,
      });
      expect(r.status).toBe(1);
    }
  });
});
