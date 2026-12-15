---
name: diagrams
version: 0.1.0
last_updated: 2026-12-15
description: Use when the user asks for a diagram, ER map, flowchart or journey and the diagram provider is enabled. Covers finding the Diagram component, the DiagramSpec props, keeping labels short, and an ER example from tables and foreign keys.
---

# Skill: Diagrams

The diagram provider lays out and draws nodes and edges the host shows in chat or on a canvas.
You never write SVG, HTML or layout code. You pick the `Diagram` component from the host's
component catalog and hand it a `DiagramSpec`.

## Find the component first

1. Call `search_components` with `"diagram"` (or the shape you need, such as "ER diagram of a
   schema" or "customer journey flowchart").
2. Call `describe_component` on the `Diagram` id to read the exact props schema.
3. Render through the host's UI-rendering tool (the one that takes a component tree). Put the
   diagram inside a layout component if the tool needs a root.

The catalog is the source of truth. The shape below is what it lists today; if the catalog
differs, follow the catalog.

## When to send a Diagram

Send one when the answer is about **structure or flow**, not numbers:

| The user asks for | Build |
|---|---|
| An ER map of a database or schema | One node per table, one row per column, edges for foreign keys |
| A flowchart of a process or decision | One node per step or decision, edges for the transitions |
| A customer journey | One node per stage, rows for what happens there, edges for the path |
| A dependency or org map | One node per item, edges for "depends on" / "reports to" |

Do not send a diagram for a plain list, a table of values, or a time series: use text or a
chart. A diagram with two nodes and no edges is a list; write it as one.

## The props: a DiagramSpec

```json
{
  "direction": "right",
  "nodes": [
    { "id": "customers", "title": "customers", "subtitle": "One row per buyer",
      "rows": [{ "id": "id", "label": "id", "detail": "uuid", "badge": "PK" },
               { "id": "email", "label": "email", "detail": "text" }] },
    { "id": "orders", "title": "orders",
      "rows": [{ "id": "id", "label": "id", "badge": "PK" },
               { "id": "customer_id", "label": "customer_id", "badge": "FK" }] }
  ],
  "edges": [
    { "id": "orders-customer", "from": "orders", "to": "customers",
      "fromRow": "customer_id", "toRow": "id", "label": "belongs to" }
  ]
}
```

- `direction`: `"right"` for ER maps (tables read left to right), `"down"` for flowcharts and
  journeys. Default is `"right"`.
- `nodes`: every `id` is unique. `title` is the box heading, `subtitle` an optional line under
  it, `rows` the field lines, `tone` an optional hint (`info`, `warning`, `success`, `danger`).
- `edges`: `from`/`to` name node ids that exist. `fromRow`/`toRow` anchor the line at that row's
  y (a foreign key leaves the `customer_id` row and arrives at the `id` row). `label` is a few
  words. `arrow` is `"none"`, `"end"` (default) or `"both"`; `style` is `"solid"` (default) or
  `"dashed"` (optional/non-identifying links).
- No count caps: a 300-table ER map is a normal input. Send the whole schema rather than cutting
  it to a "nice" size, but drop join tables nobody asked about when the map gets noisy.

## Keeping labels short

- Node title: the table or step name, not a sentence ("orders", not "The orders table").
- Row label: the column or field name as written in the schema.
- Badge: `PK`, `FK`, `UQ`, a type name. Two to four characters.
- Detail: a type or short note (`uuid`, `not null`, `owner`). Skip it when it repeats the label.
- Edge label: one to three words ("belongs to", "approves", "retries"). Long labels are
  truncated, so put the important word first.

## ER example from tables and foreign keys

Given `customers(id, email)`, `orders(id, customer_id, status)` and
`order_items(id, order_id, sku)`, where `orders.customer_id` references `customers.id` and
`order_items.order_id` references `orders.id`:

1. One node per table, in dependency order (referenced tables first).
2. One row per column, with `badge: "PK"` on the primary key and `badge: "FK"` on each foreign key.
3. One edge per foreign key, `from` the table holding it, `to` the table it references, with
   `fromRow` the FK column and `toRow` the referenced key.
4. Label the edge with the relationship ("places", "contains"), not the column name.

## What the provider draws, and what falls back

The provider draws every valid spec. It refuses (and the host falls back to a list of nodes and
edges) only when the spec is structurally wrong: an edge naming a node that does not exist, an
anchor naming a row that does not exist, or a duplicate id. Fix the id the error names and try
once more.

Interaction is read-only: the user can pan, zoom and fit the view. There is nothing to wire for
drag or edit.

## Never

- Never paste SVG, HTML, Mermaid or Graphviz code to draw a diagram. The provider owns drawing.
- Never invent tables, columns or relationships. If the schema tool returned nothing, say so.
- Never claim a diagram rendered when the host reported a refusal. Read the error, fix the id,
  and try once more.
