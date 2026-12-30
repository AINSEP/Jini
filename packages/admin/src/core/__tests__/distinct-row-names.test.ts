import { describe, expect, it } from "vitest";

import { distinctRowNames } from "../distinct-row-names.js";

const names = (titles: readonly string[]) => {
  const rows = titles.map((title, index) => ({ id: `r${index}`, title }));
  return [...distinctRowNames({ rows, id: row => row.id, name: row => row.title }).values()];
};

describe("distinctRowNames", () => {
  it("leaves unique titles as they are", () => {
    expect(names(["Home", "About"])).toEqual(["Home", "About"]);
  });

  it("numbers every row that shares a title, in list order", () => {
    expect(names(["Home", "About", "Home", "Home"])).toEqual(["Home (1)", "About", "Home (2)", "Home (3)"]);
  });

  it("skips a number another row already uses as its real title", () => {
    expect(names(["Home", "Home (1)", "Home"])).toEqual(["Home (2)", "Home (1)", "Home (3)"]);
  });

  it("counts titles that differ only in case or spacing as the same", () => {
    expect(names(["Home page", "home  page ", "HOME PAGE (1)"])).toEqual(["Home page (2)", "home  page  (3)", "HOME PAGE (1)"]);
  });

  it("numbers rows with an empty title", () => {
    expect(names(["", ""])).toEqual([" (1)", " (2)"]);
  });
});
