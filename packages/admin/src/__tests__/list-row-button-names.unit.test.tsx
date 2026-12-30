// @vitest-environment jsdom
import { render, screen, cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { widgetsLibraryColumns } from "../widgets/react/components/WidgetTableColumns.js";

afterEach(cleanup);

describe("row buttons in admin lists", () => {
  it("gives each widget's Trash button its own name, rows with the same title included", () => {
    const widgets = [{ id: "a", title: "Promo" }, { id: "b", title: "Promo" }, { id: "c", title: "News" }] as never[];
    const actions = widgetsLibraryColumns({
      t: (key: string) => key, widgetTypes: [], statusLabel: undefined, rowHandleById: new Map(), requestTrash: () => {}, rows: widgets,
    }).find(column => column.key === "actions")!;
    render(<>{widgets.map((widget, index) => <div key={index}>{actions.cell(widget, index)}</div>)}</>);

    expect(screen.getAllByRole("button").map(button => button.getAttribute("aria-label")))
      .toEqual(["Trash: Promo (1)", "Trash: Promo (2)", "Trash: News"]);
  });
});
