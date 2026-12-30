#!/usr/bin/env node
// Test:     ja - test/filter-policy.test.ts und test/filter-proxy.test.ts · netztaucher/things-mcp#13
// Rueckweg: ja - `claude mcp remove --scope user things-filter`, am 2026-12-30 auf dem Mac Studio gelaufen · netztaucher/things-mcp#13
//
// Things-Filter: MCP-Server vor dem offiziellen Server von Cultured Code
// (`thingscli mcp`). Reicht Lesen durch, prueft jeden Schreibzugriff gegen
// policy.ts und blendet alles andere aus. Nutzt nur Node-Bordmittel.
//
// Umgebung:
//   THINGS_FILTER_RULES      Pfad der Regeldatei (Pflicht, sonst kein Start)
//   THINGS_MCP_INSTRUCTIONS  Pfad der Sortierregeln (optional)
//   THINGS_FILTER_LOG        Pfad des Protokolls (optional, JSON je Zeile, ohne Titel und Notizen)
//   THINGS_FILTER_UPSTREAM   anderer Server statt thingscli (nur fuer Tests)

import { spawn } from "child_process";
import { appendFileSync, mkdirSync, readFileSync } from "fs";
import { dirname } from "path";
import { createInterface } from "readline";
import { loadInstructions } from "../instructions.js";
import { checkWrite, isAllowedTool, parseRules, rulesText, WRITE_TOOL } from "./policy.js";
import type { Rules } from "./policy.js";

const THINGSCLI = "/Applications/Things3.app/Contents/MacOS/thingscli";
const OWN_ID = "things-filter:";
const LOOKUP_TIMEOUT_MS = 15000;

type Msg = Record<string, unknown>;
const isObj = (v: unknown): v is Msg => typeof v === "object" && v !== null && !Array.isArray(v);

function readRules(): Rules {
  const file = process.env.THINGS_FILTER_RULES;
  if (!file) throw new Error("THINGS_FILTER_RULES fehlt");
  return parseRules(readFileSync(file, "utf8"));
}

let rules: Rules;
try {
  rules = readRules();
} catch (err) {
  console.error(
    `ERROR: Things-Filter startet nicht ohne gueltige Regeln: ${(err as Error).message}`
  );
  process.exit(1);
}
const instructions = [rulesText(rules), loadInstructions()].filter(Boolean).join("\n\n");

const child = spawn(process.env.THINGS_FILTER_UPSTREAM || THINGSCLI, ["mcp"], {
  stdio: ["pipe", "pipe", "inherit"],
});
child.on("error", (err) => {
  console.error(`ERROR: offizieller Things-Server startet nicht: ${err.message}`);
  process.exit(1);
});
child.on("exit", (code) => process.exit(code ?? 1));
child.stdin.on("error", () => process.exit(1));

const toClient = (m: unknown) => process.stdout.write(JSON.stringify(m) + "\n");
const toThings = (m: unknown) => child.stdin.write(JSON.stringify(m) + "\n");

/** Methode je offener Anfrage, damit die Antwort richtig behandelt wird. */
const pending = new Map<unknown, string>();
const lookups = new Map<string, (result: unknown) => void>();
let lookupCount = 0;

function log(tool: unknown, args: unknown, reasons: string[]): void {
  const file = process.env.THINGS_FILTER_LOG;
  if (!file) return;
  const items = isObj(args) && Array.isArray(args.items) ? args.items.filter(isObj) : [];
  const entry = {
    time: new Date().toISOString(),
    tool,
    allowed: reasons.length === 0,
    dryRun: isObj(args) && args.dryRun === true,
    items: items.map((i) => ({
      type: i.type,
      operation: i.operation ?? "create",
      id: i.id,
      fields: isObj(i.attributes) ? Object.keys(i.attributes) : [],
    })),
    reasons,
  };
  try {
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, JSON.stringify(entry) + "\n", { mode: 0o600 });
  } catch (err) {
    console.error(`WARN: Protokoll nicht schreibbar: ${(err as Error).message}`);
  }
}

function callThings(name: string, args: Msg): Promise<unknown> {
  const id = `${OWN_ID}${++lookupCount}`;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      lookups.delete(id);
      resolve(undefined);
    }, LOOKUP_TIMEOUT_MS);
    lookups.set(id, (result) => {
      clearTimeout(timer);
      resolve(result);
    });
    toThings({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });
  });
}

/** Im Eingang liegt, was weder Startdatum noch Liste hat. Nicht pruefbar gilt als Verstoss. */
async function inboxReasons(ids: string[]): Promise<string[]> {
  if (!ids.length) return [];
  const unclear = ["Lage des Todos nicht pruefbar, when deshalb gesperrt"];
  const result = await callThings("FindItems", { ids: [...new Set(ids)] });
  try {
    if (!isObj(result) || result.isError === true) return unclear;
    const text = (result.content as { text: string }[])[0].text;
    const items = (JSON.parse(text) as { items: Msg[] }).items;
    for (const id of ids) {
      const item = items.find((i) => i.id === id);
      if (!item || !isObj(item.attributes)) return unclear;
      const a = item.attributes;
      if (a.when === undefined && !a["list-id"] && !a["heading-id"]) {
        return ["Todo liegt im Eingang. Mit when wuerde es ihn verlassen, das macht Marco selbst"];
      }
    }
    return [];
  } catch {
    return unclear;
  }
}

async function handleCall(msg: Msg): Promise<void> {
  const params = isObj(msg.params) ? msg.params : {};
  const name = params.name;
  let reasons: string[] = [];
  if (!isAllowedTool(name)) {
    reasons = [`Werkzeug ${String(name)} ist gesperrt`];
  } else if (name === WRITE_TOOL) {
    const verdict = checkWrite(params.arguments, rules);
    reasons = verdict.reasons;
    if (!reasons.length) reasons = await inboxReasons(verdict.mustNotBeInInbox);
  }
  if (name === WRITE_TOOL || reasons.length) log(name, params.arguments, reasons);
  if (!reasons.length) {
    toThings(msg);
    return;
  }
  pending.delete(msg.id);
  const text = `Things-Filter hat abgelehnt, nichts wurde geaendert:\n- ${reasons.join("\n- ")}`;
  toClient({
    jsonrpc: "2.0",
    id: msg.id,
    result: { isError: true, content: [{ type: "text", text }] },
  });
}

function rpcError(id: unknown, message: string): void {
  toClient({ jsonrpc: "2.0", id: id ?? null, error: { code: -32600, message } });
}

function fromClient(line: string): void {
  if (!line.trim()) return;
  let msg: unknown;
  try {
    msg = JSON.parse(line);
  } catch {
    rpcError(null, "Kein gueltiges JSON");
    return;
  }
  if (!isObj(msg)) {
    rpcError(null, "Sammelanfragen sind gesperrt");
    return;
  }
  // Weitergereicht wird immer die geparste Nachricht, nie die Rohzeile: so sieht Things genau das,
  // was geprueft wurde (z. B. bei doppelten JSON-Schluesseln).
  if (typeof msg.method !== "string") {
    toThings(msg); // Antwort auf eine Anfrage des Servers
    return;
  }
  if (msg.method.startsWith("notifications/")) {
    if (msg.id === undefined) toThings(msg);
    return;
  }
  const idOk = typeof msg.id === "number" || typeof msg.id === "string";
  if (!idOk || String(msg.id).startsWith(OWN_ID) || pending.has(msg.id)) {
    rpcError(msg.id, "Ungueltige id");
    return;
  }
  if (!["initialize", "ping", "tools/list", "tools/call"].includes(msg.method)) {
    toClient({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "Method not found" } });
    return;
  }
  pending.set(msg.id, msg.method);
  if (msg.method === "tools/call") void handleCall(msg);
  else toThings(msg);
}

function fromThings(line: string): void {
  if (!line.trim()) return;
  let msg: unknown;
  try {
    msg = JSON.parse(line);
  } catch {
    console.error("WARN: unlesbare Zeile vom Things-Server verworfen");
    return;
  }
  if (!isObj(msg)) return;
  if (typeof msg.method === "string") {
    toClient(msg);
    return;
  }
  if (typeof msg.id === "string" && msg.id.startsWith(OWN_ID)) {
    lookups.get(msg.id)?.(msg.result);
    lookups.delete(msg.id);
    return;
  }
  const method = pending.get(msg.id);
  pending.delete(msg.id);
  if (isObj(msg.result)) {
    if (method === "initialize") {
      const own = msg.result.instructions;
      msg.result.instructions = [instructions, own].filter(Boolean).join("\n\n");
    }
    if (method === "tools/list" && Array.isArray(msg.result.tools)) {
      msg.result.tools = msg.result.tools.filter((t) => isObj(t) && isAllowedTool(t.name));
    }
  }
  toClient(msg);
}

createInterface({ input: process.stdin })
  .on("line", fromClient)
  .on("close", () => child.stdin.end());
createInterface({ input: child.stdout }).on("line", fromThings);
