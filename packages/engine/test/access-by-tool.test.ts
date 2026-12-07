import { afterEach, expect, test } from "bun:test";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  type CustomDeps,
  connectCustomServer,
  getAgentAccess,
  type McpConnect,
  mcpSessionOver,
  refreshCustomServer,
  saveCustomTools,
  setAgentAccess,
} from "../src";
import { type Fixture, setup } from "./fixtures";

let f: Fixture | undefined;
afterEach(async () => {
  await f?.close();
  f = undefined;
});

/** A server that lists tickets; `extra` adds a tool it lists later. */
function ticketsMcp() {
  const state = { extra: false };
  const connect: McpConnect = async () => {
    const server = new McpServer({ name: "tickets", version: "1" });
    const tool = (name: string) =>
      server.registerTool(name, { description: name, inputSchema: { id: z.number().optional() } }, async () => ({
        content: [{ type: "text", text: `${name} done` }],
      }));
    tool("ticket_list");
    tool("ticket_create");
    if (state.extra) tool("ticket_search");
    const [client, end] = InMemoryTransport.createLinkedPair();
    await server.connect(end);
    return mcpSessionOver(client);
  };
  return { connect, state };
}

test("tools allowed one by one: a tool the server lists later is off until someone allows it", async () => {
  f = await setup();
  const fx = f;
  const mcp = ticketsMcp();
  const deps: CustomDeps = {
    db: f.db,
    keyWrappers: [f.keyWrapper],
    publicUrl: "https://chat.example.com",
    resolveHost: async () => ["93.184.216.34"],
    connect: mcp.connect,
  };
  const started = await connectCustomServer(deps, f.owner.id, f.org.id, {
    serverUrl: "https://tickets.example.com/mcp",
    apiKey: "placeholder",
    label: "Tickets",
  });
  if (started.status !== "connected") throw new Error(`expected connected, got ${started.status}`);
  const server = started.server;
  await saveCustomTools(deps, f.owner.id, f.org.id, server.id, {
    label: "Tickets",
    tools: [
      { name: "ticket_list", access: "read", label: "Listar tickets" },
      { name: "ticket_create", access: "write", label: "Abrir ticket" },
    ],
  });
  const tools = async () => {
    const tree = await getAgentAccess(fx.db, fx.owner.id, fx.org.id, fx.agent.id);
    const conn = tree.connectors.find((c) => c.connectionId === server.id);
    return { conn, by: new Map(conn?.scopes.flatMap((s) => s.tools).map((t) => [t.name, t.state])) };
  };
  const listed = await tools();
  const list = [...listed.by.keys()].find((n) => n.endsWith("ticket_list"));
  if (!list) throw new Error(`no ticket_list in ${[...listed.by.keys()]}`);

  // What "Escolher ferramentas" saves: the one tool, no `connector:*`, none of its scopes, no denial.
  await setAgentAccess(f.db, f.owner.id, f.org.id, f.agent.id, {
    all: false,
    connectors: {},
    scopes: [],
    tools: { allow: [{ connectionId: server.id, name: list }], deny: [] },
  });
  const before = await tools();
  expect(before.conn?.state).toBe("off");
  expect(before.by.get(list)).toBe("granted");
  expect([...before.by].filter(([n]) => n !== list).every(([, s]) => s === "off")).toBe(true);

  // The server lists a new read tool and someone classifies it: this agent still doesn't get it.
  mcp.state.extra = true;
  const again = await refreshCustomServer(deps, f.owner.id, f.org.id, server.id);
  expect(again.tools.some((t) => t.name === "ticket_search")).toBe(true);
  await saveCustomTools(deps, f.owner.id, f.org.id, server.id, {
    label: "Tickets",
    tools: [{ name: "ticket_search", access: "read", label: "Buscar tickets" }],
  });
  const after = await tools();
  const added = [...after.by.keys()].find((n) => n.endsWith("ticket_search"));
  if (!added) throw new Error(`no ticket_search in ${[...after.by.keys()]}`);
  expect(after.by.get(added)).toBe("off");
  expect(after.by.get(list)).toBe("granted");
});
