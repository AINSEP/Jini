import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const read = (name: string) => readFileSync(new URL(`../${name}`, import.meta.url), "utf8");

it("every string on the consent overview tab has a translation in all 21 locales", () => {
  const keys = [...read("ConsentOverviewTab.tsx").matchAll(/\bt\("([^"]+)"\)/g)].map((match) => match[1]!);
  const dictionaries = ["a", "b", "c", "d", "e"].map((part) => read(`consent-dictionary.locales-${part}.ts`)).join("");
  const short = [...new Set(keys)].filter((key) => dictionaries.split(`${JSON.stringify(key)}:`).length - 1 < 21);
  expect(short).toEqual([]);
});
