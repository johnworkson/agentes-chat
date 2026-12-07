import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { featureKeysEn } from "../../src/features/i18n/keys.en";
import { featureKeysPtBR } from "../../src/features/i18n/keys.pt-BR";

const src = (path: string) => readFileSync(join(import.meta.dir, "../../src", path), "utf8");

/** The source from `from` on, `length` characters of it (a handler's body). */
function after(text: string, from: string, length = 900): string {
  const at = text.indexOf(from);
  expect([from, at >= 0]).toEqual([from, true]);
  return text.slice(at, at + length);
}

// A level saves at once and replaces an agent's tool-by-tool list on the connector, so a custom list asks first.
describe("a level over a custom list asks first", () => {
  const open = after(src("features/connectors/Access.tsx"), "const open = () =>", 700);

  test("only a custom list asks, in the system's confirmation, before the level saves", () => {
    expect(open).toContain('if (current === "custom")');
    expect(open).toContain('title: t("mobile.connectors.replaceCustomTitle"),');
    expect(open).toContain('text: t("mobile.connectors.replaceCustomText"),');
    expect(open).toContain('action: t("mobile.connectors.replaceCustom"),');
    expect(open).toContain('cancel: t("common.cancel"),');
    expect(open).toContain("onConfirm: () => choose(level),");
    expect(open.indexOf("confirmAction({")).toBeLessThan(open.indexOf("onConfirm: () => choose(level)"));
    // Any other level changes as before, with no question.
    expect(open).toContain("else choose(level);");
  });

  test("the words, in both languages", () => {
    const words = (keys: object) => {
      const c = (keys as { connectors: Record<string, string> }).connectors;
      return [c.replaceCustomTitle, c.replaceCustomText, c.replaceCustom];
    };
    expect(words(featureKeysPtBR)).toEqual([
      "Substituir a lista personalizada?",
      "Este agente usa só algumas ferramentas deste conector. Escolher um nível troca essa lista pelo nível inteiro.",
      "Substituir",
    ]);
    expect(words(featureKeysEn)).toEqual([
      "Replace the custom list?",
      "This agent uses only some of this connector's tools. Choosing a level swaps that list for the whole level.",
      "Replace",
    ]);
  });
});
