/**
 * TBC (tbc6): the egress proxy (`OUTBOUND_VIA_PROXY`, ADR 0210 addendum of 2026-11-30) together with the custom MCP
 * server's reach of v0.1.29 (`localMcp`, #1755). What must hold in production, where the hub has no route and no DNS
 * of its own, leaves only through the Squid in `HTTPS_PROXY`, and reaches the internal MCP gateway
 * (`https://mcp-gateway.tbc.internal`, listed in `OUTBOUND_ALLOW_HOSTS`) directly:
 *
 * - http:// never goes through the proxy, nor anywhere but the operator's listed network (it would carry a key or a
 *   token in clear text);
 * - every public address, and every name not resolved here, goes through the proxy by name;
 * - the gateway, listed and private, is reached directly and pinned, and still gets the caller's signed statement
 *   (`MCP_CALLER_IDENTITY`) over https, never over http.
 *
 * The numbers follow the study's list (upstream-detalhado-2026-12-08.md §3.5).
 */
import { afterEach, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import type { request as httpsRequest } from "node:https";
import { OutboundAddressError } from "@agenteschat/adapters";
import { eq, schema } from "@agenteschat/db";
import {
  CALLER_META_KEY,
  type ConnectorDeps,
  connectCustomServer,
  createConnectorToolSource,
  createLinkPreviews,
  postPersonMessage,
  saveCustomTools,
} from "../src";
import { allowOutbound, assertPublicHttpsUrl, outboundViaProxy, publicHttpsFetch } from "../src/net-guard";
import { closeWorlds } from "./autonomy/harness";
import { fakeGithubMcp } from "./fake-mcp";
import { type Fixture, setup } from "./fixtures";

const PROXY = "http://egress-proxy:3128/";
const GATEWAY = "mcp-gateway.tbc.internal";

const noDns = async (host: string): Promise<never> => {
  throw new Error(`getaddrinfo EAI_AGAIN ${host}`);
};
const at =
  (...addresses: string[]) =>
  async () =>
    addresses.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));

const refusal = (work: Promise<unknown>) => work.then(() => null).catch((e: unknown) => e);
const code = (work: Promise<unknown>) => refusal(work).then((e) => (e as { code?: string } | null)?.code ?? null);

/** node:http(s).request as the pinned path uses it: every request recorded, answered with `status`. */
function fakeRequest(status = 200, body = "ok") {
  const sent: { options: Record<string, unknown>; body: unknown }[] = [];
  const request = ((options: Record<string, unknown>, callback: (res: unknown) => void) => {
    const req = new EventEmitter() as EventEmitter & { end(body?: unknown): void; destroy(error?: Error): void };
    req.destroy = (error) => {
      if (error) req.emit("error", error);
      req.emit("close");
    };
    req.end = (sentBody) => {
      sent.push({ options, body: sentBody });
      const res = Object.assign(new EventEmitter(), {
        statusCode: status,
        headers: {},
        pause: () => {},
        resume: () => {},
        destroy: () => {},
      });
      queueMicrotask(() => {
        callback(res);
        res.emit("data", Buffer.from(body));
        res.emit("end");
        req.emit("close");
      });
    };
    return req;
  }) as unknown as typeof httpsRequest;
  return { request, sent };
}

/** Bun's `fetch` with its `proxy` option, as the proxied path uses it. */
function fakeProxied(reply: (url: string) => Response | Promise<Response> = () => new Response("ok")) {
  const calls: { url: string; init: RequestInit & { proxy?: unknown } }[] = [];
  const proxied = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input instanceof Request ? input.url : input);
    calls.push({ url, init });
    return reply(url);
  }) as unknown as typeof fetch;
  return { proxied, calls };
}

afterEach(() => {
  outboundViaProxy();
  allowOutbound();
});

test("1. proxy on, http:// to a name that doesn't resolve here: refused by the check and by the fetch, nothing sent", async () => {
  outboundViaProxy(PROXY);
  // The check: the unresolved name is not left to the proxy when it is http://.
  expect(await code(assertPublicHttpsUrl("http://mcp.acme.example/mcp", noDns, { localMcp: true }))).toBe(
    "url.not_found",
  );
  // The same name over https is left to the proxy, as before (control).
  expect(await code(assertPublicHttpsUrl("https://mcp.acme.example/mcp", noDns, { localMcp: true }))).toBeNull();
  const request = fakeRequest();
  const proxy = fakeProxied();
  const guarded = publicHttpsFetch({
    localMcp: true,
    resolve: noDns,
    request: request.request,
    proxied: proxy.proxied,
  });
  // The fetch fails as a name it can't find (a TypeError), never reaching the proxy or a socket.
  const e = await refusal(guarded("http://mcp.acme.example/mcp", { method: "POST", body: "{}" }));
  expect(e).toBeInstanceOf(TypeError);
  // A name that resolves to nothing at all is the same.
  expect(
    await refusal(
      publicHttpsFetch({ localMcp: true, resolve: at(), proxied: proxy.proxied })("http://x.acme.example/"),
    ),
  ).toBeInstanceOf(TypeError);
  expect(proxy.calls).toEqual([]);
  expect(request.sent).toEqual([]);
});

test("2. proxy on, http:// to a listed host on 10.x or 100.x: over node:http, port 80, pinned, never the proxy", async () => {
  outboundViaProxy(PROXY);
  allowOutbound({ hosts: ["*.lan.example.com"], cidrs: ["10.0.0.0/8", "100.64.0.0/10"] });
  for (const address of ["10.1.2.3", "100.100.1.2"]) {
    expect(
      await code(assertPublicHttpsUrl("http://nas.lan.example.com/mcp", async () => [address], { localMcp: true })),
    ).toBeNull();
    const request = fakeRequest();
    const proxy = fakeProxied();
    const guarded = publicHttpsFetch({
      localMcp: true,
      resolve: at(address),
      request: request.request,
      proxied: proxy.proxied,
    });
    expect(await (await guarded("http://nas.lan.example.com/mcp")).text()).toBe("ok");
    expect(request.sent[0]?.options).toMatchObject({ protocol: "http:", port: 80, hostname: "nas.lan.example.com" });
    expect(request.sent[0]?.options.servername).toBeUndefined();
    expect(proxy.calls).toEqual([]);
  }
});

test("3. proxy on, http:// to a public address, by name or literal: refused, nothing sent", async () => {
  outboundViaProxy(PROXY);
  allowOutbound({ hosts: ["*.lan.example.com"], cidrs: ["10.0.0.0/8"] });
  expect(
    await code(assertPublicHttpsUrl("http://pub.lan.example.com/", async () => ["93.184.216.34"], { localMcp: true })),
  ).toBe("url.http_not_listed");
  expect(await code(assertPublicHttpsUrl("http://93.184.216.34/", noDns, { localMcp: true }))).toBe(
    "url.http_not_listed",
  );
  const request = fakeRequest();
  const proxy = fakeProxied();
  for (const [url, resolve] of [
    ["http://pub.lan.example.com/mcp", at("93.184.216.34")],
    ["http://93.184.216.34/mcp", noDns],
  ] as const) {
    const guarded = publicHttpsFetch({ localMcp: true, resolve, request: request.request, proxied: proxy.proxied });
    expect(await refusal(guarded(url))).toBeInstanceOf(OutboundAddressError);
  }
  expect(proxy.calls).toEqual([]);
  expect(request.sent).toEqual([]);
});

test("4. proxy on, https:// to the listed gateway on a private address: direct and pinned, never the proxy (production)", async () => {
  outboundViaProxy(PROXY);
  allowOutbound({ hosts: [GATEWAY] });
  const url = `https://${GATEWAY}/mcp`;
  expect(await code(assertPublicHttpsUrl(url, async () => ["172.20.0.5"], { localMcp: true }))).toBeNull();
  // Unlisted, the internal name stays refused even behind the proxy.
  allowOutbound();
  expect(await code(assertPublicHttpsUrl(url, async () => ["172.20.0.5"], { localMcp: true }))).toBe("url.internal");
  allowOutbound({ hosts: [GATEWAY] });
  const request = fakeRequest();
  const proxy = fakeProxied();
  const guarded = publicHttpsFetch({
    localMcp: true,
    resolve: at("172.20.0.5"),
    request: request.request,
    proxied: proxy.proxied,
  });
  const res = await guarded(url, { method: "POST", body: '{"jsonrpc":"2.0"}' });
  expect(await res.text()).toBe("ok");
  expect(request.sent[0]?.options).toMatchObject({
    protocol: "https:",
    port: 443,
    hostname: GATEWAY,
    servername: GATEWAY,
  });
  expect(request.sent[0]?.options.headers).toMatchObject({ "content-length": "17" });
  expect(proxy.calls).toEqual([]);
});

test("5. proxy on, localhost with localMcp: direct when listed, refused when not", async () => {
  outboundViaProxy(PROXY);
  const request = fakeRequest();
  const proxy = fakeProxied();
  const guarded = publicHttpsFetch({
    localMcp: true,
    resolve: at("127.0.0.1"),
    request: request.request,
    proxied: proxy.proxied,
  });
  expect(await refusal(guarded("http://localhost:3845/mcp"))).toBeInstanceOf(OutboundAddressError);
  expect(
    await code(assertPublicHttpsUrl("http://localhost:3845/mcp", async () => ["127.0.0.1"], { localMcp: true })),
  ).toBe("url.internal");
  allowOutbound({ hosts: ["localhost"] });
  expect(await (await guarded("http://localhost:3845/mcp")).text()).toBe("ok");
  expect(request.sent[0]?.options).toMatchObject({ protocol: "http:", port: "3845", hostname: "localhost" });
  expect(proxy.calls).toEqual([]);
});

test("6. proxy on, a public IP literal over https: through the proxy", async () => {
  outboundViaProxy(PROXY);
  const request = fakeRequest();
  const proxy = fakeProxied();
  const guarded = publicHttpsFetch({ resolve: noDns, request: request.request, proxied: proxy.proxied });
  expect(await (await guarded("https://1.1.1.1/")).text()).toBe("ok");
  expect(proxy.calls.map((c) => [c.url, c.init.proxy])).toEqual([["https://1.1.1.1/", PROXY]]);
  expect(request.sent).toEqual([]);
});

test("7. direct (a computer's agents' proxy) with a name that doesn't resolve: not found, even with the proxy on", async () => {
  outboundViaProxy(PROXY);
  expect(await code(assertPublicHttpsUrl("https://proxy.acme.example:3128/", noDns, { direct: true }))).toBe(
    "url.not_found",
  );
  expect(await code(assertPublicHttpsUrl("https://proxy.acme.example:3128/", noDns))).toBeNull();
});

test("8. link previews behind the proxy: page and oEmbed through it, a redirect inward refused, a refusal no card", async () => {
  const realFetch = globalThis.fetch;
  const asked: { url: string; proxy: unknown }[] = [];
  const pages: Record<string, () => Response> = {
    "https://news.example.com/story": () =>
      new Response(
        `<!doctype html><html><head><title>A story</title><link rel="alternate" type="application/json+oembed" href="https://oembed.example.com/x?u=1"></head><body></body></html>`,
        { headers: { "content-type": "text/html; charset=utf-8" } },
      ),
    "https://oembed.example.com/x?u=1": () =>
      Response.json({ title: "A story", thumbnail_url: "https://cdn.example.com/p.jpg", provider_name: "News" }),
    "https://moved.example.com/": () => new Response(null, { status: 301, headers: { location: "https://10.0.0.5/" } }),
  };
  try {
    outboundViaProxy(PROXY);
    globalThis.fetch = (async (input: string | URL | Request, init: RequestInit & { proxy?: unknown } = {}) => {
      const url = String(input instanceof Request ? input.url : input);
      asked.push({ url, proxy: init.proxy });
      // The Squid refuses every host off its list: Bun reports the refused tunnel as an error.
      if (url.startsWith("https://blocked.example.com/")) throw new Error("ERR_PROXY_TUNNEL 403");
      const page = pages[url];
      return page ? page() : new Response("no", { status: 404 });
    }) as typeof fetch;
    // No `http` given: the previews take the guarded outboundFetch, as in production.
    const previews = createLinkPreviews({ resolveHost: noDns });
    const card = await previews.preview("https://news.example.com/story");
    expect(card).toMatchObject({ title: "A story", image: "https://cdn.example.com/p.jpg", siteName: "News" });
    expect(await previews.preview("https://moved.example.com/")).toBeNull();
    expect(await previews.preview("https://blocked.example.com/page")).toBeNull();
    expect(asked.map((a) => a.url)).toEqual([
      "https://news.example.com/story",
      "https://oembed.example.com/x?u=1",
      "https://moved.example.com/",
      "https://blocked.example.com/page",
    ]);
    // Every request went through the proxy, and the redirect to a private address was never asked.
    expect(asked.every((a) => a.proxy === PROXY)).toBe(true);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("9. proxy on, a listed name that resolves to a private and a public address: refused (it would skip the proxy)", async () => {
  allowOutbound({ hosts: [GATEWAY] });
  const request = fakeRequest();
  const proxy = fakeProxied();
  const mixed = at("172.20.0.5", "93.184.216.34");
  outboundViaProxy(PROXY);
  for (const reach of [{}, { localMcp: true }]) {
    const guarded = publicHttpsFetch({ ...reach, resolve: mixed, request: request.request, proxied: proxy.proxied });
    expect(await refusal(guarded(`https://${GATEWAY}/mcp`))).toBeInstanceOf(OutboundAddressError);
  }
  expect(request.sent).toEqual([]);
  expect(proxy.calls).toEqual([]);
  // Without the proxy nothing changes from v0.1.29: the name is reached directly.
  outboundViaProxy();
  const plain = publicHttpsFetch({ resolve: mixed, request: request.request, proxied: proxy.proxied });
  expect(await (await plain(`https://${GATEWAY}/mcp`)).text()).toBe("ok");
});

let f: Fixture | undefined;
afterEach(async () => {
  await f?.close();
  f = undefined;
  await closeWorlds();
});

test("10. the gateway listed in MCP_CALLER_IDENTITY: its https:// calls carry the caller's statement, http:// ones don't", async () => {
  outboundViaProxy(PROXY);
  allowOutbound({ hosts: [GATEWAY] });
  const fx = await setup();
  f = fx;
  const mcp = fakeGithubMcp();
  const deps: ConnectorDeps = {
    db: fx.db,
    keyWrappers: [fx.keyWrapper],
    publicUrl: "https://hubagentes.example.com",
    resolveHost: async () => ["172.20.0.5"],
    connect: mcp.connect,
  };
  const started = await connectCustomServer(deps, fx.owner.id, fx.org.id, {
    serverUrl: `https://${GATEWAY}/mcp`,
    apiKey: "test-key",
    label: "Gateway",
  });
  if (started.status !== "connected") throw new Error(`expected connected, got ${started.status}`);
  const conn = started.server.id;
  await saveCustomTools(deps, fx.owner.id, fx.org.id, conn, {
    label: "Gateway",
    tools: [{ name: "pull_request_read", access: "read", label: "Read" }],
  });
  const msg = await postPersonMessage({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, fx.general.id, {
    body: "x",
  });
  const [run] = await fx.db
    .insert(schema.agentRuns)
    .values({
      orgId: fx.org.id,
      agentId: fx.agent.id,
      channelId: fx.general.id,
      threadRootId: msg.id,
      triggerMessageId: msg.id,
      trigger: "mention",
      hop: 1,
    })
    .returning();
  const ctx = {
    db: fx.db,
    orgId: fx.org.id,
    agentId: fx.agent.id,
    runId: run?.id ?? "",
    channelId: fx.general.id,
    threadRootId: msg.id,
    triggerMessageId: msg.id,
  };
  const statement = async () => {
    const source = createConnectorToolSource({ ...deps, callerIdentity: new Map([[GATEWAY, "s".repeat(32)]]) });
    const tool = (await source.tools(ctx)).find((t) => t.name === "gateway_pull_request_read");
    if (!tool) throw new Error("the gateway's tool isn't offered");
    mcp.requests.length = 0;
    await tool.execute({ owner: "a", repo: "b", pullNumber: 1 }, ctx);
    return mcp.requests
      .filter((r) => r.method === "tools/call")
      .map((r) => (r.params?._meta as Record<string, unknown> | undefined)?.[CALLER_META_KEY]);
  };
  const [signed] = await statement();
  expect(typeof signed).toBe("string");
  const claims = JSON.parse(Buffer.from(String(signed).split(".")[1] ?? "", "base64url").toString());
  expect(claims).toMatchObject({ aud: GATEWAY, iss: "https://hubagentes.example.com", user: fx.owner.id, conn });
  await fx.db
    .update(schema.connectorConnections)
    .set({ serverUrl: `http://${GATEWAY}/mcp` })
    .where(eq(schema.connectorConnections.id, conn));
  expect(await statement()).toEqual([undefined]);
});
