// TBC fork (T123, Q277): `TBC_CATALOGO_CONECTORES` hides the connectors store's buttons we don't use.
import { describe, expect, test } from "bun:test";
import { connectorListing } from "../src";

describe("TBC fork: the store lists only the ids TBC_CATALOGO_CONECTORES names", () => {
  const upstream = connectorListing({ oauthApps: {} });

  test("unset: every entry, as upstream lists them", () => {
    expect(upstream.length).toBeGreaterThan(50);
    expect(connectorListing({ oauthApps: {}, tbcVisiveis: undefined })).toEqual(upstream);
  });

  test("a list: only those, each as upstream lists it, in upstream's order; an unknown id adds nothing", () => {
    const ids = ["gmail-tbc", "tbc-google-agenda", "github", "nao-existe"];
    const listed = connectorListing({ oauthApps: {}, tbcVisiveis: new Set(ids) });
    expect(listed.map((e) => e.id)).toEqual(["github", "tbc-google-agenda", "gmail-tbc"]);
    expect(listed).toEqual(upstream.filter((e) => ids.includes(e.id)));
    // The WhatsApp Business button (Composio) is hidden unless named.
    expect(listed.some((e) => e.id === "whatsapp")).toBe(false);
    expect(upstream.some((e) => e.id === "whatsapp")).toBe(true);
  });

  test("empty: none", () => {
    expect(connectorListing({ oauthApps: {}, tbcVisiveis: new Set() })).toEqual([]);
  });

  test("filtered after the pick between a service's two entries: Linear with its OAuth app stays our connector", () => {
    const oauthApps = { linear: { clientId: "id", clientSecret: "secret" } };
    const listed = connectorListing({ oauthApps, tbcVisiveis: new Set(["linear"]) });
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ id: "linear", kind: "catalog" });
  });
});
