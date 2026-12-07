import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { AccessInput } from "@agenteschat/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ADA_ID, createFakeApi, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(2);
};
const type = (el: Element, value: string) => act(async () => fireEvent.change(el, { target: { value } }));
const gh = (name: string) => ({ connectionId: "conn-gh", name });
const puts = (state: ReturnType<typeof seedState>) =>
  state.calls.filter((c) => c.method === "access.set").map((c) => c.args[2] as AccessInput);
const githubLevels = () => screen().getByRole("radiogroup", { name: "Nível em GitHub" });
const checkedLevel = () =>
  within(githubLevels())
    .getAllByRole("radio")
    .find((r) => r.getAttribute("aria-checked") === "true")?.textContent;
const saveBar = () => screen().queryByRole("region", { name: "Alterações não salvas" });
const confirmDialog = () => screen().queryByRole("dialog", { name: "Trocar a lista personalizada?" });

/** Ada's page on Ferramentas e acesso; with `allow`, GitHub is a list chosen tool by tool. */
async function page(allow?: string[], query = "?tab=access") {
  const state = seedState();
  const api = createFakeApi(state);
  if (allow) {
    await api.access.set(ORG_ID, ADA_ID, {
      all: false,
      connectors: {},
      scopes: [{ connectionId: null, scope: "memory:write" }],
      tools: { allow: allow.map(gh), deny: [] },
    });
  }
  state.calls.length = 0;
  await renderApp(`/org/${ORG_ID}/agents/${ADA_ID}${query}`, { api });
  await settle(8);
  return { state, api };
}

describe("Escolher ferramentas: a connector's tools one by one", () => {
  test("search, check only what it found, save: the PUT allows exactly those tools and nothing broader", async () => {
    const { state } = await page();
    expect(checkedLevel()).toBe("Sem acesso");
    await click(screen().getByRole("button", { name: "Escolher ferramentas de GitHub" }));
    const dialog = screen().getByRole("dialog", { name: "Ferramentas de GitHub" });
    const boxes = () => within(dialog).getAllByRole("checkbox");
    // "Marcar todas", then the three tools, none on.
    expect(boxes()).toHaveLength(4);
    expect(boxes().every((b) => b.getAttribute("aria-checked") === "false")).toBe(true);
    // The tool that always asks says so, with the lock: only merge.
    const asking = [...dialog.querySelectorAll(".scope-row")].filter((r) => r.textContent?.includes("pede aprovação"));
    expect(asking).toHaveLength(1);
    expect(asking[0]?.querySelector(".ac-iconline .ac-icon")).toBeTruthy();

    await type(within(dialog).getByLabelText("Buscar ferramenta"), "merge");
    expect(boxes()).toHaveLength(2);
    const all = within(dialog).getByRole("checkbox", { name: "Marcar todas as encontradas" });
    await click(all);
    await type(within(dialog).getByLabelText("Buscar ferramenta"), "");
    // Only the one found is on: the others stay as they were.
    const on = boxes()
      .slice(1)
      .map((b) => b.getAttribute("aria-checked"));
    expect(on.filter((x) => x === "true")).toHaveLength(1);
    expect(within(dialog).getByRole("checkbox", { name: "Marcar todas" }).getAttribute("aria-checked")).toBe("mixed");
    // And one more by hand: the first tool.
    const first = boxes()
      .slice(1)
      .find((b) => b.getAttribute("aria-checked") === "false") as HTMLElement;
    await click(first);

    await click(within(dialog).getByRole("button", { name: "Salvar" }));
    await settle(8);
    expect(screen().queryByRole("dialog", { name: "Ferramentas de GitHub" })).toBeNull();
    const put = puts(state).at(-1) as AccessInput;
    expect(puts(state)).toHaveLength(1);
    expect(put.connectors["conn-gh"]).toBeUndefined();
    expect(put.scopes.some((s) => s.connectionId === "conn-gh")).toBe(false);
    expect(put.tools.deny).toEqual([]);
    expect(put.tools.allow.map((x) => x.name).sort()).toEqual(
      ["github_list_pull_requests", "github_merge_pull_request"].sort(),
    );
    // The rest of Ada's grants stay.
    expect(put.scopes).toContainEqual({ connectionId: null, scope: "memory:write" });
    // Saved at once, no save bar; the row reads custom with its count.
    expect(saveBar()).toBeNull();
    expect(checkedLevel()).toBe("Personalizado (2 de 3)");
  });

  test("picking a level over a custom list asks first: Cancelar keeps the list, Trocar puts the level", async () => {
    const { state } = await page(["github_create_pull_request"]);
    expect(checkedLevel()).toBe("Personalizado (1 de 3)");
    await click(within(githubLevels()).getByRole("radio", { name: "Ler" }));
    const dialog = confirmDialog() as HTMLElement;
    expect(dialog.textContent).toContain("GitHub");
    await click(within(dialog).getByRole("button", { name: "Cancelar" }));
    expect(confirmDialog()).toBeNull();
    expect(checkedLevel()).toBe("Personalizado (1 de 3)");
    expect(saveBar()).toBeNull();

    await click(within(githubLevels()).getByRole("radio", { name: "Ler" }));
    await click(within(confirmDialog() as HTMLElement).getByRole("button", { name: "Trocar" }));
    expect(checkedLevel()).toBe("Ler");
    expect(saveBar()).toBeTruthy();
    expect(puts(state)).toHaveLength(0);
  });

  test("Mudar todos over a custom list asks first, then sets every connector", async () => {
    await page(["github_create_pull_request"]);
    const all = screen().getByRole("button", { name: "Mudar todos" });
    await act(async () => fireEvent.pointerDown(all, { button: 0, ctrlKey: false }));
    await settle(2);
    await click(within(screen().getByRole("menu", { name: "Mudar todos" })).getByRole("menuitem", { name: "Ler" }));
    const dialog = confirmDialog() as HTMLElement;
    expect(dialog.textContent).toContain("GitHub");
    await click(within(dialog).getByRole("button", { name: "Trocar" }));
    expect(checkedLevel()).toBe("Ler");
  });

  test("Mudar todos with no custom list asks nothing", async () => {
    await page();
    const all = screen().getByRole("button", { name: "Mudar todos" });
    await act(async () => fireEvent.pointerDown(all, { button: 0, ctrlKey: false }));
    await settle(2);
    await click(within(screen().getByRole("menu", { name: "Mudar todos" })).getByRole("menuitem", { name: "Ler" }));
    expect(confirmDialog()).toBeNull();
    expect(checkedLevel()).toBe("Ler");
  });

  test("the fact sheet says how many tools a custom list has on", async () => {
    await page(["github_create_pull_request", "github_merge_pull_request"], "");
    const work = screen().getByRole("region", { name: "Como trabalha" });
    await click(within(work).getByRole("button", { name: "Pode usar" }));
    const uses = screen().getByRole("dialog", { name: "Pode usar" });
    expect(uses.textContent).toContain("GitHub · Personalizado (2 de 3)");
  });
});

describe("Agentes e acesso: a matrix click over a custom list", () => {
  test("asks first; Cancelar saves nothing, Trocar saves the next level", async () => {
    const state = seedState();
    const api = createFakeApi(state);
    await api.access.set(ORG_ID, ADA_ID, {
      all: false,
      connectors: {},
      scopes: [{ connectionId: null, scope: "memory:write" }],
      tools: { allow: [gh("github_list_pull_requests")], deny: [] },
    });
    state.calls.length = 0;
    await renderApp(`/org/${ORG_ID}/settings/access`, { api });
    await settle(8);
    const section = within(screen().getByRole("region", { name: "Acesso dos agentes" }));
    const cell = section.getByRole("button", { name: "Ada em GitHub: Personalizado" });
    await click(cell);
    expect(confirmDialog()?.textContent).toContain("Ada · GitHub");
    await click(within(confirmDialog() as HTMLElement).getByRole("button", { name: "Cancelar" }));
    expect(puts(state)).toHaveLength(0);

    await click(section.getByRole("button", { name: "Ada em GitHub: Personalizado" }));
    await click(within(confirmDialog() as HTMLElement).getByRole("button", { name: "Trocar" }));
    await settle(6);
    expect(puts(state)).toHaveLength(1);
    const put = puts(state)[0] as AccessInput;
    expect(put.scopes).toContainEqual({ connectionId: "conn-gh", scope: "github:repo.read" });
    expect(put.tools.allow).toEqual([]);
    expect(section.getByRole("button", { name: "Ada em GitHub: Ler" })).toBeTruthy();
  });
});
