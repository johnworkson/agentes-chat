import { describe, expect, test } from "bun:test";
import type { AccessState, AgentAccess } from "../src/api/types";
import {
  ACCESS_ROWS_MAX,
  inputWithTools,
  levelIn,
  levelOf,
  resourcesOf,
  toolCount,
  tooManyRows,
} from "../src/lib/access-levels";

/**
 * A tree as the backend builds it (packages/engine/src/access.ts): a tool its scope gives and a tool allowed on its
 * own are both `granted`; only the scope's own state tells them apart.
 */
function tree(grants: {
  all?: boolean;
  whole?: boolean;
  scopes?: string[];
  allow?: string[];
  deny?: string[];
}): AgentAccess {
  const scopes = [
    { scope: "github:repo.read", tools: ["github_get_file", "github_list_prs"], sensitive: false },
    { scope: "github:pr.write", tools: ["github_create_pr"], sensitive: false },
    { scope: "github:pr.merge", tools: ["github_merge_pr"], sensitive: true },
  ];
  const scopeState = (scope: string): AccessState =>
    grants.scopes?.includes(scope) ? "granted" : grants.whole || grants.all ? "inherited" : "off";
  const toolState = (name: string, scope: string): AccessState => {
    if (grants.deny?.includes(name)) return "denied";
    if (grants.allow?.includes(name)) return "granted";
    if (grants.whole) return "inherited";
    if (grants.scopes?.includes(scope)) return "granted";
    return grants.all ? "inherited" : "off";
  };
  return {
    all: grants.all ?? false,
    builtins: [
      {
        scope: "memory:write",
        label: "Memória",
        state: grants.all ? "inherited" : "granted",
        tools: [
          {
            name: "memory_remember",
            label: "Lembrar",
            description: "",
            readOnly: false,
            connectionId: null,
            scope: "memory:write",
            sensitive: false,
            state: grants.all ? "inherited" : "granted",
          },
        ],
      },
    ],
    connectors: [
      {
        connectionId: "conn-gh",
        connector: "github",
        label: "GitHub",
        custom: false,
        state: grants.whole ? "granted" : grants.all ? "inherited" : "off",
        scopes: scopes.map((s) => ({
          scope: s.scope,
          label: s.scope,
          state: scopeState(s.scope),
          tools: s.tools.map((name) => ({
            name,
            label: name,
            description: "",
            readOnly: s.scope.endsWith(".read"),
            connectionId: "conn-gh",
            scope: s.scope,
            sensitive: s.sensitive,
            state: toolState(name, s.scope),
          })),
        })),
      },
    ],
  };
}
const github = (access: AgentAccess) => {
  const r = resourcesOf(access).find((x) => x.id === "connector:conn-gh");
  if (!r) throw new Error("github");
  return r;
};
const gh = (name: string) => ({ connectionId: "conn-gh", name });

describe("tools allowed one by one", () => {
  test("only tools allowed on their own read as custom: a tool added later wouldn't come", () => {
    // Exactly the read tools, one by one: not "Ler" (that is the read scope, which brings new read tools too).
    expect(levelIn(tree({ allow: ["github_get_file", "github_list_prs"] }), "connector:conn-gh")).toBe("custom");
    // Every tool, one by one: not "Ler e escrever" (that is the whole connection).
    expect(
      levelIn(
        tree({ allow: ["github_get_file", "github_list_prs", "github_create_pr", "github_merge_pr"] }),
        "connector:conn-gh",
      ),
    ).toBe("custom");
    expect(github(tree({ allow: ["github_create_pr"] })).byTool).toBe(true);
  });

  test("the levels still read as before", () => {
    expect(levelIn(tree({}), "connector:conn-gh")).toBe("none");
    expect(levelIn(tree({ scopes: ["github:repo.read"] }), "connector:conn-gh")).toBe("read");
    expect(levelIn(tree({ whole: true }), "connector:conn-gh")).toBe("write");
    expect(levelIn(tree({ all: true }), "connector:conn-gh")).toBe("write");
    // The read scope and one more tool on its own: custom, as before.
    const mixed = github(tree({ scopes: ["github:repo.read"], allow: ["github_create_pr"] }));
    expect(mixed.byTool).toBe(false);
    expect(levelOf(mixed)).toBe("custom");
  });

  test("Personalizado (N de M): the tools it has on, of all of them", () => {
    expect(toolCount(github(tree({ allow: ["github_get_file", "github_merge_pr"] })))).toEqual({ on: 2, total: 4 });
    expect(toolCount(github(tree({ scopes: ["github:repo.read"], deny: ["github_list_prs"] })))).toEqual({
      on: 1,
      total: 4,
    });
  });

  test("the PUT gives the connector exactly the tools picked: no connector:*, no scope, no denial; the rest stays", () => {
    const access = tree({ whole: true, scopes: ["github:repo.read"], deny: ["github_merge_pr"] });
    const raw = [
      { connectionId: "conn-gh", scope: "github:repo.read" },
      { connectionId: "conn-gh", scope: "github:old.scope" },
    ];
    const put = inputWithTools(access, raw, "connector:conn-gh", ["github_get_file", "github_merge_pr"]);
    expect(put).toEqual({
      all: false,
      connectors: {},
      scopes: [{ connectionId: null, scope: "memory:write" }],
      tools: { allow: [gh("github_get_file"), gh("github_merge_pr")], deny: [] },
    });
    // Nothing picked is "Sem acesso"; a name it doesn't have, or twice, counts once or not at all.
    expect(inputWithTools(access, [], "connector:conn-gh", []).tools).toEqual({ allow: [], deny: [] });
    expect(
      inputWithTools(access, [], "connector:conn-gh", ["github_get_file", "github_get_file", "other_tool"]).tools.allow,
    ).toEqual([gh("github_get_file")]);
  });

  test("under 'all tools' the others are spelled out first, so only this connector changes", () => {
    const put = inputWithTools(tree({ all: true }), [], "connector:conn-gh", ["github_list_prs"]);
    expect(put.all).toBe(false);
    expect(put.scopes).toContainEqual({ connectionId: null, scope: "memory:write" });
    expect(put.connectors).toEqual({});
    expect(put.tools.allow).toEqual([gh("github_list_prs")]);
  });

  test("a body over the server's limit is caught before the PUT", () => {
    const many = Array.from({ length: ACCESS_ROWS_MAX + 1 }, (_, i) => gh(`t${i}`));
    const ok = { all: false, connectors: {}, scopes: [], tools: { allow: many.slice(1), deny: [] } };
    expect(tooManyRows(ok)).toBe(false);
    expect(tooManyRows({ ...ok, tools: { allow: many, deny: [] } })).toBe(true);
  });
});
