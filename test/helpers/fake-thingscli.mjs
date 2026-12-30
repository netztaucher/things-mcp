#!/usr/bin/env node
// Ersatz fuer thingscli: spiegelt jeden Werkzeugaufruf zurueck, aendert nichts.
import process from "node:process";
import { createInterface } from "readline";

const tools = ["FindItems", "CreateOrUpdateItems", "DeleteItems", "SetSettings", "NeuesWerkzeug"];
const items = [
  { type: "to-do", id: "im-eingang", attributes: { title: "a" } },
  { type: "to-do", id: "im-projekt", attributes: { title: "b", "list-id": "p1", when: "anytime" } },
];
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n");
const text = (o) => ({ content: [{ type: "text", text: JSON.stringify(o) }] });

createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
  if (method === "initialize") {
    send({
      id,
      result: {
        protocolVersion: params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: "Things", version: "fake" },
        instructions: "ORIGINAL",
      },
    });
  } else if (method === "tools/list") {
    send({
      id,
      result: { tools: tools.map((name) => ({ name, inputSchema: { type: "object" } })) },
    });
  } else if (method === "tools/call" && params.name === "FindItems") {
    const ids = params.arguments.ids ?? [];
    send({ id, result: text({ items: items.filter((i) => ids.includes(i.id)) }) });
  } else if (method === "tools/call") {
    send({ id, result: text({ angekommen: params }) });
  }
});
