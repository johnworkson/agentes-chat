import { afterEach, describe, expect, test } from "bun:test";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  CONNECTOR_BRANDS,
  type CustomDeps,
  catalogConnector,
  completeOAuth,
  connectCustomServer,
  connectorListing,
  connectorStates,
  MCP_PRESETS,
  type McpConnect,
  mcpPreset,
  mcpSessionOver,
  presetForServer,
  setOwnOAuthClient,
} from "../src";
import { CONNECTOR_NAMES } from "../src/connectors/sites";
import { allowOutbound } from "../src/net-guard";
import { type Fixture, setup } from "./fixtures";

/** The TBC fork's cards (ADR 0016, 2026-12-07): Google's own MCP servers and the Gmail gateway. */

let f: Fixture;
afterEach(async () => {
  allowOutbound();
  await f?.close();
});

const AGENDA = "https://calendarmcp.googleapis.com/mcp/v1self";
const DRIVE = "https://drivemcp.googleapis.com/mcp/v1self";
const SHEETS = "https://sheetsmcp.googleapis.com/mcp/v1self";
const GATEWAY = "https://mcp-gateway.tbc.internal/mcp";
const G = "https://www.googleapis.com/auth/";
const EXCHANGE = "https://oauth2.googleapis.com/token";

describe("the TBC's cards in the catalog", () => {
  test("four cards, at their servers, each signing in as a person's own; names no other card has", () => {
    expect(
      ["gmail-tbc", "tbc-google-agenda", "tbc-google-drive", "tbc-google-sheets"].map((id) => {
        const p = mcpPreset(id);
        return [id, p?.label, p?.serverUrl, p?.personalOnly, p?.composio];
      }),
    ).toEqual([
      ["gmail-tbc", "Gmail", GATEWAY, true, undefined],
      ["tbc-google-agenda", "Agenda Google", AGENDA, true, undefined],
      ["tbc-google-drive", "Drive Google", DRIVE, true, undefined],
      ["tbc-google-sheets", "Planilhas Google", SHEETS, true, undefined],
    ]);
    // `connectorStates` takes a service by its label: none of the Composio cards' own.
    const labels = MCP_PRESETS.map((p) => p.label.toLowerCase());
    expect(new Set(labels).size).toBe(labels.length);
    for (const taken of ["google calendar", "google drive", "google sheets"]) {
      expect(MCP_PRESETS.filter((p) => p.label.toLowerCase() === taken && !p.composio)).toEqual([]);
    }
    // Only these four sign in as a person's own alone.
    expect(MCP_PRESETS.filter((p) => p.personalOnly).map((p) => p.id)).toEqual([
      "tbc-google-agenda",
      "tbc-google-drive",
      "tbc-google-sheets",
      "gmail-tbc",
    ]);
  });

  test("the store lists them ready to connect, with Google's and Gmail's marks, as a person's own", () => {
    const listed = connectorListing({ oauthApps: {} });
    const entry = (id: string) => listed.find((e) => e.id === id);
    expect(entry("tbc-google-agenda")).toMatchObject({
      kind: "remote_mcp",
      available: true,
      soon: false,
      serverUrl: AGENDA,
      personalOnly: true,
      iconUrl: "/connectors/googlecalendar.svg",
    });
    expect(entry("tbc-google-drive")).toMatchObject({ personalOnly: true, iconUrl: "/connectors/googledrive.svg" });
    expect(entry("tbc-google-sheets")).toMatchObject({ personalOnly: true, iconUrl: "/connectors/googlesheets.svg" });
    expect(entry("gmail-tbc")).toMatchObject({
      available: true,
      serverUrl: GATEWAY,
      personalOnly: true,
      iconUrl: "/connectors/gmail.svg",
      brandColor: CONNECTOR_BRANDS.gmail?.color,
    });
    // The Composio cards stay as they were, with no lock of ours.
    expect(entry("google-calendar")).not.toHaveProperty("personalOnly");
  });

  test("each card asks for its own scopes; the gateway signs in at its own server, with none of ours", () => {
    expect(mcpPreset("tbc-google-agenda")?.scopes).toEqual([
      `${G}calendar.calendarlist.readonly`,
      `${G}calendar.events.readonly`,
      `${G}calendar.events`,
      `${G}calendar.events.freebusy`,
      "offline_access",
    ]);
    expect(mcpPreset("tbc-google-drive")?.scopes).toEqual([`${G}drive.file`, "offline_access"]);
    expect(mcpPreset("tbc-google-sheets")?.scopes).toEqual([`${G}spreadsheets`, "offline_access"]);
    expect(mcpPreset("gmail-tbc")?.scopes).toBeUndefined();
  });

  test("the words people use find the TBC's cards, not the Composio ones", () => {
    expect(catalogConnector("agenda")?.id).toBe("tbc-google-agenda");
    expect(catalogConnector("Agenda Google")?.id).toBe("tbc-google-agenda");
    expect(catalogConnector("gmail")?.id).toBe("gmail-tbc");
    expect(catalogConnector("planilhas")?.id).toBe("tbc-google-sheets");
    expect(catalogConnector("Drive Google")?.id).toBe("tbc-google-drive");
    // `find_tools` names a connector when every word of one of its names is in the query: one word each.
    for (const [id, word] of [
      ["tbc-google-agenda", "Agenda"],
      ["tbc-google-agenda", "Calendar"],
      ["tbc-google-drive", "Drive"],
      ["tbc-google-sheets", "Planilha"],
      ["gmail-tbc", "Gmail"],
    ] as const) {
      expect(CONNECTOR_NAMES[id]).toContain(word);
    }
  });
});

/** Google's MCP servers as far as signing in goes (OpenID discovery, no registration), and one tool to list. */
function google() {
  const http = (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if ([AGENDA, DRIVE, SHEETS].includes(url.toString()) && init?.method === "POST") {
      return new Response("unauthorized", {
        status: 401,
        headers: {
          "www-authenticate": `Bearer resource_metadata="${url.origin}/.well-known/oauth-protected-resource/mcp/v1self"`,
        },
      });
    }
    if (url.pathname.startsWith("/.well-known/oauth-protected-resource")) {
      return Response.json({
        resource: `${url.origin}/mcp/v1self`,
        authorization_servers: ["https://accounts.google.com/"],
      });
    }
    if (url.toString() === "https://accounts.google.com/.well-known/openid-configuration") {
      return Response.json({
        issuer: "https://accounts.google.com",
        authorization_endpoint: "https://accounts.google.com/o/oauth2/v2/auth",
        token_endpoint: EXCHANGE,
        code_challenge_methods_supported: ["plain", "S256"],
        scopes_supported: ["openid", "email", "profile"],
      });
    }
    if (url.toString() === EXCHANGE) {
      return Response.json({ access_token: "at-1", refresh_token: "rt-1", expires_in: 3599 });
    }
    return new Response("not found", { status: 404 });
  }) as unknown as typeof fetch;
  return http;
}

const connect: McpConnect = async () => {
  const server = new McpServer({ name: "calendar", version: "1" });
  server.registerTool(
    "list_events",
    { description: "List events", inputSchema: {}, annotations: { readOnlyHint: true } },
    async () => ({ content: [{ type: "text", text: "none" }] }),
  );
  const [client, transport] = InMemoryTransport.createLinkedPair();
  await server.connect(transport);
  return mcpSessionOver(client);
};

async function googleDeps() {
  f = await setup();
  const deps: CustomDeps = {
    db: f.db,
    keyWrappers: [f.keyWrapper],
    publicUrl: "https://chat.example.com",
    resolveHost: async () => ["93.184.216.34"],
    connect,
    http: google(),
  };
  // The workspace's own Google app, its one scope list for every Google server (what the TBC saved before the cards).
  await setOwnOAuthClient(deps, f.owner.id, f.org.id, {
    serverUrl: AGENDA,
    clientId: "1234-abc.apps.googleusercontent.com",
    clientSecret: "fake-google-secret",
    scopes: `${G}calendar.events ${G}drive.file ${G}spreadsheets offline_access`,
  });
  return deps;
}

const scopeOf = (started: Awaited<ReturnType<typeof connectCustomServer>>) => {
  if (started.status !== "oauth") throw new Error(`expected oauth, got ${JSON.stringify(started)}`);
  return new URL(started.authorizeUrl).searchParams.get("scope");
};

describe("signing in on a TBC card", () => {
  test("each Google server asks for its card's scopes alone, not the app's whole list", async () => {
    const deps = await googleDeps();
    const ask = (serverUrl: string) =>
      connectCustomServer(deps, f.owner.id, f.org.id, { serverUrl, personal: true }).then(scopeOf);
    expect(await ask(DRIVE)).toBe(`${G}drive.file offline_access`);
    expect(await ask(SHEETS)).toBe(`${G}spreadsheets offline_access`);
    expect((await ask(AGENDA))?.split(" ")).toEqual([
      `${G}calendar.calendarlist.readonly`,
      `${G}calendar.events.readonly`,
      `${G}calendar.events`,
      `${G}calendar.events.freebusy`,
      "offline_access",
    ]);
  });

  test("the team's sign-in is refused on the server for Google and the Gmail gateway; the team's key connects", async () => {
    const deps = await googleDeps();
    // As the TBC's server lets the hub reach the gateway (`OUTBOUND_ALLOW_HOSTS`).
    allowOutbound({ hosts: ["mcp-gateway.tbc.internal"] });
    for (const serverUrl of [AGENDA, DRIVE, SHEETS, GATEWAY, `${AGENDA}/`]) {
      await expect(connectCustomServer(deps, f.owner.id, f.org.id, { serverUrl })).rejects.toMatchObject({
        code: "connector.personal_only",
      });
    }
    // The gateway's shared connection (the hub's key; each call says who is behind it) stays the team's: it connects,
    // its Reconectar takes a new key, and only a sign-in in its place is refused.
    const key = { serverUrl: GATEWAY, apiKey: "hub-key-for-tests", personal: false };
    const team = await connectCustomServer(deps, f.owner.id, f.org.id, key);
    if (team.status !== "connected") throw new Error(`expected connected, got ${JSON.stringify(team)}`);
    expect(team.server).toMatchObject({ authType: "api_key" });
    expect(team.server.ownerUserId ?? null).toBeNull();
    const connectionId = team.server.id;
    expect(
      await connectCustomServer(deps, f.owner.id, f.org.id, { ...key, apiKey: `${key.apiKey}-2`, connectionId }),
    ).toMatchObject({ status: "connected", outcome: "reconnected" });
    await expect(
      connectCustomServer(deps, f.owner.id, f.org.id, { serverUrl: GATEWAY, connectionId }),
    ).rejects.toMatchObject({ code: "connector.personal_only" });
  });

  test("a calendar connected by its address before the cards is the card's, with no migration", async () => {
    const deps = await googleDeps();
    // As the hub named it with no name typed: its host.
    const started = await connectCustomServer(deps, f.owner.id, f.org.id, {
      serverUrl: AGENDA,
      label: "calendarmcp.googleapis.com",
      personal: true,
    });
    if (started.status !== "oauth") throw new Error(`expected oauth, got ${JSON.stringify(started)}`);
    const state = new URL(started.authorizeUrl).searchParams.get("state") ?? "";
    const { connection } = await completeOAuth(deps, { id: f.owner.id }, { state, code: "c" });
    expect(connection.label).toBe("calendarmcp.googleapis.com");
    expect(presetForServer(connection.serverUrl)?.id).toBe("tbc-google-agenda");
    // Agents see it as the card's service, held by its person.
    const states = await connectorStates(
      f.db,
      f.org.id,
      { oauthApps: {} },
      { usable: [], listed: [{ connectionId: connection.id }] },
      f.owner.id,
    );
    expect(states.find((s) => s.label === "Agenda Google")).toMatchObject({
      state: "not_given",
      connectionIds: [connection.id],
    });
    // "Gmail" is the gateway's card, to connect; the Composio mailbox, off here, is a service of its own.
    expect(states.find((s) => s.label === "Gmail")).toMatchObject({ state: "not_connected" });
    expect(states.find((s) => s.label === "Gmail")?.names).toContain("gmail-tbc");
    expect(states.find((s) => s.label === "Gmail (Composio)")).toMatchObject({ state: "unavailable" });
  });
});
