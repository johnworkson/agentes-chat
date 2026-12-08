import { describe, expect, test } from "bun:test";
import { levelAsksFirst } from "../../src/features/connectors/logic";
import { featureKeysEn } from "../../src/features/i18n/keys.en";
import { featureKeysPtBR } from "../../src/features/i18n/keys.pt-BR";

// A level saves at once and replaces an agent's tool-by-tool list on the connector, so a custom list asks first.
describe("a level over a custom list asks first", () => {
  test("only a custom list asks; any other level changes as before, with no question", () => {
    expect(levelAsksFirst("custom")).toBe(true);
    for (const level of ["none", "read", "write", "approval", "full", null, undefined]) {
      expect(levelAsksFirst(level)).toBe(false);
    }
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
