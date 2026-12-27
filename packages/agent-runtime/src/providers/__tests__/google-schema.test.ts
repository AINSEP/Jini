import assert from "node:assert/strict";
import { test } from "vitest";
import { googleParametersOf, sanitizeGoogleSchema, coerceNumericEnumStringsToNumbers } from "../google-schema.js";
function isPlainObject(value: unknown): value is Record<string, unknown> { return typeof value === "object" && value !== null && !Array.isArray(value); }
test("a union that collapses to a non-array type loses its array-only keywords", () => {
    const parameters = googleParametersOf({ descriptor: { id: "guide", inputSchema: {
        type: "object",
        properties: {
            topic: { type: ["string", "array"], minLength: 1, minItems: 1, maxItems: 1, items: { type: "string" } },
            tags: { type: ["array", "null"], minItems: 1, items: { type: "string" } },
        },
    } } });
    assert.deepEqual(parameters.properties, {
        topic: { type: "string", minLength: 1 },
        tags: { type: "array", minItems: 1, items: { type: "string" }, nullable: true },
    });
});
test("sanitizeGoogleSchema strips additionalProperties/$schema/$ref/$defs at the top level", () => {
    const input = {
        $schema: "http://json-schema.org/draft-07/schema#",
        type: "object",
        additionalProperties: false,
        properties: { name: { type: "string" } },
        required: ["name"],
    };
    assert.deepEqual(sanitizeGoogleSchema({ schema: input }), {
        type: "object",
        properties: { name: { type: "string" } },
        required: ["name"],
    });
});
test("sanitizeGoogleSchema strips the same keys when nested in properties/items/anyOf, and preserves everything else", () => {
    const input = {
        type: "object",
        additionalProperties: false,
        properties: {
            tags: {
                type: "array",
                items: { type: "object", additionalProperties: false, properties: { id: { type: "string" } } },
            },
            target: {
                anyOf: [
                    { type: "object", $ref: "#/$defs/widget", additionalProperties: false },
                    { type: "null" },
                ],
            },
            note: { type: "string", description: "kept", enum: ["a", "b"], format: "date-time", default: "a" },
        },
        $defs: { widget: { type: "object" } },
        required: ["tags"],
    };
    assert.deepEqual(sanitizeGoogleSchema({ schema: input }), {
        type: "object",
        properties: {
            tags: {
                type: "array",
                items: { type: "object", properties: { id: { type: "string" } } },
            },
            target: {
                anyOf: [{ type: "object" }, { type: "null" }],
            },
            note: { type: "string", description: "kept", enum: ["a", "b"], format: "date-time", default: "a" },
        },
        required: ["tags"],
    });
});
test("sanitizeGoogleSchema leaves non-schema values (primitives, empty object) untouched", () => {
    assert.equal(sanitizeGoogleSchema({ schema: "x" }), "x");
    assert.equal(sanitizeGoogleSchema({ schema: 5 }), 5);
    assert.equal(sanitizeGoogleSchema({ schema: null }), null);
    assert.deepEqual(sanitizeGoogleSchema({ schema: {} }), {});
});
test("sanitizeGoogleSchema converts const to enum, top-level and nested", () => {
    const input = {
        type: "object",
        properties: {
            kind: { const: "entryRef" },
            target: { type: "object", properties: { discriminator: { const: "x" } } },
        },
    };
    assert.deepEqual(sanitizeGoogleSchema({ schema: input }), {
        type: "object",
        properties: {
            kind: { type: "string", enum: ["entryRef"] },
            target: { type: "object", properties: { discriminator: { type: "string", enum: ["x"] } } },
        },
    });
});
test("sanitizeGoogleSchema converts a const nested exactly 2 properties-levels deep, matching the owner's real error path (declaration[102].parameters.properties[4].value.properties[0].value)", () => {
    const input = {
        type: "object",
        properties: {
            a: { type: "string" },
            b: { type: "string" },
            c: { type: "string" },
            d: { type: "string" },
            target: { type: "object", properties: { kind: { const: "entryRef" }, entryId: { type: "string" } } },
        },
    };
    const sanitized = sanitizeGoogleSchema({ schema: input }) as {
        properties: {
            target: {
                properties: {
                    kind: unknown;
                };
            };
        };
    };
    assert.deepEqual(sanitized.properties.target.properties.kind, { type: "string", enum: ["entryRef"] });
});
test("sanitizeGoogleSchema collapses a type array (JSON-Schema nullable idiom) to a single type plus nullable, top-level and nested", () => {
    assert.deepEqual(sanitizeGoogleSchema({ schema: { type: ["string", "null"] } }), { type: "string", nullable: true });
    assert.deepEqual(sanitizeGoogleSchema({ schema: { type: ["null", "integer"] } }), { type: "integer", nullable: true });
    assert.deepEqual(sanitizeGoogleSchema({ schema: { type: ["string"] } }), { type: "string" });
    const nested = {
        type: "object",
        properties: {
            ledgerEventId: { type: ["string", "null"], description: "nullable id" },
        },
    };
    assert.deepEqual(sanitizeGoogleSchema({ schema: nested }), {
        type: "object",
        properties: { ledgerEventId: { type: "string", nullable: true, description: "nullable id" } },
    });
});
test("sanitizeGoogleSchema stringifies a numeric enum and forces type to string, top-level and nested", () => {
    const input = { type: "integer", enum: [301, 302, 307, 308], description: "status" };
    assert.deepEqual(sanitizeGoogleSchema({ schema: input }), { type: "string", enum: ["301", "302", "307", "308"], description: "status" });
    const nested = { type: "object", properties: { statusCode: { type: "integer", enum: [301, 302] } } };
    assert.deepEqual(sanitizeGoogleSchema({ schema: nested }), { type: "object", properties: { statusCode: { type: "string", enum: ["301", "302"] } } });
    const stringEnum = { type: "string", enum: ["active", "disabled"] };
    assert.deepEqual(sanitizeGoogleSchema({ schema: stringEnum }), stringEnum);
});
test("sanitizeGoogleSchema converts oneOf to anyOf, merging with a sibling anyOf if present, and preserving arbitrary property names inside each branch", () => {
    const oneOfOnly = { oneOf: [{ type: "string" }, { type: "number" }] };
    assert.deepEqual(sanitizeGoogleSchema({ schema: oneOfOnly }), { anyOf: [{ type: "string" }, { type: "number" }] });
    const oneOfWithSiblingAnyOf = { anyOf: [{ type: "boolean" }], oneOf: [{ type: "string" }] };
    assert.deepEqual(sanitizeGoogleSchema({ schema: oneOfWithSiblingAnyOf }), { anyOf: [{ type: "boolean" }, { type: "string" }] });
    const taggedUnion = {
        oneOf: [
            { type: "object", additionalProperties: false, required: ["kind", "entryId"], properties: { kind: { const: "entryRef" }, entryId: { type: "string" } } },
            { type: "object", additionalProperties: false, required: ["kind", "href"], properties: { kind: { const: "url" }, href: { type: "string" } } },
        ],
    };
    assert.deepEqual(sanitizeGoogleSchema({ schema: taggedUnion }), {
        anyOf: [
            { type: "object", required: ["kind", "entryId"], properties: { kind: { type: "string", enum: ["entryRef"] }, entryId: { type: "string" } } },
            { type: "object", required: ["kind", "href"], properties: { kind: { type: "string", enum: ["url"] }, href: { type: "string" } } },
        ],
    });
});
test("sanitizeGoogleSchema inlines a non-recursive $ref/$defs pointer by value", () => {
    const input = {
        type: "object",
        properties: { name: { $ref: "#/$defs/nonEmptyString" } },
        $defs: { nonEmptyString: { type: "string", minLength: 1 } },
    };
    assert.deepEqual(sanitizeGoogleSchema({ schema: input }), {
        type: "object",
        properties: { name: { type: "string", minLength: 1 } },
    });
});
test("sanitizeGoogleSchema inlines a genuinely recursive $ref/$defs schema up to MAX_GOOGLE_REF_DEPTH, then substitutes a valid non-recursive stub instead of looping forever", () => {
    const input = {
        type: "object",
        $defs: {
            node: {
                type: "object",
                properties: { id: { type: "string" }, children: { type: "array", items: { $ref: "#/$defs/node" } } },
            },
        },
        properties: { root: { $ref: "#/$defs/node" } },
    };
    const output = sanitizeGoogleSchema({ schema: input }) as Record<string, unknown>;
    const serialized = JSON.stringify(output);
    assert.ok(serialized.length < 20000, `expected a bounded output size, got ${serialized.length} chars`);
    assert.ok(!serialized.includes("$ref"));
    assert.ok(!serialized.includes("$defs"));
    const root = (output.properties as Record<string, unknown>).root as Record<string, unknown>;
    assert.equal(root.type, "object");
    assert.ok(isPlainObject((root.properties as Record<string, unknown>).children));
});
test("coerceNumericEnumStringsToNumbers converts a numeric-looking string at a found path back to a number, and leaves everything else alone", () => {
    const paths = ["statusCode"];
    assert.deepEqual(coerceNumericEnumStringsToNumbers({ input: { statusCode: "301", fromPattern: "/old" }, paths: paths }), { statusCode: 301, fromPattern: "/old" });
    assert.deepEqual(coerceNumericEnumStringsToNumbers({ input: { statusCode: 301 }, paths: paths }), { statusCode: 301 });
    assert.deepEqual(coerceNumericEnumStringsToNumbers({ input: { statusCode: "not-a-number" }, paths: paths }), { statusCode: "not-a-number" });
    const input = { anything: "x" };
    assert.equal(coerceNumericEnumStringsToNumbers({ input: input, paths: [] }), input);
    assert.deepEqual(coerceNumericEnumStringsToNumbers({ input: { target: { statusCode: "302" } }, paths: ["target.statusCode"] }), { target: { statusCode: 302 } });
});

test('the wire schema repairs truncated recursive arrays and honors the per-call reference bound', async () => {
  const { googleParametersOf } = await import('../google-schema.js');
  const descriptor = { id: 'tree', inputSchema: { type: 'object', $defs: { children: { type: 'array', items: { $ref: '#/$defs/children' } } }, properties: { children: { $ref: '#/$defs/children' } } } };
  const original = structuredClone(descriptor);
  const output = googleParametersOf({ descriptor }, { maxRefDepth: 0 });
  const children = (output.properties as Record<string, Record<string, unknown>>).children!;
  assert.equal(children.type, 'array');
  assert.deepEqual(children.items, { type: 'string', description: 'Contents simplified for Gemini compatibility.' });
  assert.deepEqual(descriptor, original);
});

test("googleParametersOf substitutes an empty closed object schema for a tool that declares no inputSchema", async () => {
  const { googleParametersOf } = await import("../google-schema.js");
  assert.deepEqual(googleParametersOf({ descriptor: { id: "ping" } }), { type: "object", required: [], properties: {} });
});

test("sanitizeGoogleSchema infers a const's type from the literal when no type is declared", () => {
  assert.deepEqual(sanitizeGoogleSchema({ schema: { const: true } }), { description: "Allowed values: true.", type: "boolean" });
  assert.deepEqual(sanitizeGoogleSchema({ schema: { const: 3 } }), { description: "Allowed values: 3.", type: "integer" });
  assert.deepEqual(sanitizeGoogleSchema({ schema: { const: 1.5 } }), { description: "Allowed values: 1.5.", type: "number" });
  assert.deepEqual(sanitizeGoogleSchema({ schema: { const: "x" } }), { enum: ["x"], type: "string" });
});

test("sanitizeGoogleSchema collapses a type array of only null to a nullable string", () => {
  assert.deepEqual(sanitizeGoogleSchema({ schema: { type: ["null"] } }), { type: "string", nullable: true });
});

test("sanitizeGoogleSchema drops null from an enum instead of forwarding a value Gemini rejects", () => {
  assert.deepEqual(sanitizeGoogleSchema({ schema: { type: "string", enum: ["a", null, "b"] } }), { type: "string", enum: ["a", "b"] });
});

test("sanitizeGoogleSchema resolves an external or dangling $ref to a generic object rather than failing", () => {
  assert.deepEqual(sanitizeGoogleSchema({ schema: { $ref: "https://example.test/schema.json" } }), { type: "object" });
  assert.deepEqual(sanitizeGoogleSchema({ schema: { $ref: "#/$defs/missing" } }), { type: "object" });
});

test("the terminal reference stub keeps the target's type and description, defaulting an untyped target to object", () => {
  const defs = { typed: { type: "string", description: "A label." }, untyped: { minLength: 1 } };
  assert.deepEqual(sanitizeGoogleSchema({ schema: { $ref: "#/$defs/typed" } }, { defs, maxRefDepth: 0 }), {
    type: "string",
    description: "A label. (further nesting simplified for Gemini compatibility)",
  });
  assert.deepEqual(sanitizeGoogleSchema({ schema: { $ref: "#/$defs/untyped" } }, { defs, maxRefDepth: 0 }), {
    type: "object",
    description: "(further nesting simplified for Gemini compatibility)",
  });
});

test("nested schemas without a type become objects, while non-object members of items/anyOf pass through unchanged", () => {
  assert.deepEqual(sanitizeGoogleSchema({ schema: { type: "object", properties: { loose: { description: "anything" } } } }), {
    type: "object",
    properties: { loose: { type: "object", description: "anything" } },
  });
  assert.deepEqual(sanitizeGoogleSchema({ schema: { anyOf: [true, { type: "string" }] } }), { anyOf: [true, { type: "string" }] });
});

test("findNumericEnumPaths reports numeric enums through nested properties and ignores non-schema values", async () => {
  const { findNumericEnumPaths } = await import("../google-schema.js");
  const schema = { type: "object", properties: { code: { type: "integer", enum: [301, 302] }, nested: { type: "object", properties: { level: { type: "number", enum: [1.5] } } }, name: { type: "string", enum: ["a"] } } };
  assert.deepEqual(findNumericEnumPaths({ schema }), ["code", "nested.level"]);
  assert.deepEqual(findNumericEnumPaths({ schema: { type: "integer", enum: [1] } }, { prefix: ["root"] }), ["root"]);
  assert.deepEqual(findNumericEnumPaths({ schema: "not a schema" }), []);
});

test("coerceNumericEnumStringsToNumbers leaves the input untouched when a path hops through a non-object or is absent, and never mutates the argument", () => {
  const input = { target: "flat", other: { statusCode: "7" } };
  const frozen = structuredClone(input);
  assert.equal(coerceNumericEnumStringsToNumbers({ input, paths: ["target.statusCode"] }), input);
  assert.equal(coerceNumericEnumStringsToNumbers({ input, paths: ["missing.statusCode"] }), input);
  assert.equal(coerceNumericEnumStringsToNumbers({ input: "scalar", paths: ["a"] }), "scalar");
  assert.deepEqual(coerceNumericEnumStringsToNumbers({ input: { code: "   " }, paths: ["code"] }), { code: "   " });
  const coerced = coerceNumericEnumStringsToNumbers({ input, paths: ["other.statusCode"] });
  assert.deepEqual(coerced, { target: "flat", other: { statusCode: 7 } });
  assert.deepEqual(input, frozen);
});


test("sanitizeGoogleSchema describes unsupported boolean literals without emitting invalid Gemini enums", () => {
  const schema = { type: "object", properties: {
    use: { type: "boolean", const: false, description: "Stop using this key." },
    enabled: { type: "boolean", enum: [true] },
  } };
  assert.deepEqual(sanitizeGoogleSchema({ schema }), { type: "object", properties: {
    use: { type: "boolean", description: "Stop using this key. Allowed values: false." },
    enabled: { type: "boolean", description: "Allowed values: true." },
  } });
  assert.deepEqual(schema.properties.use, { type: "boolean", const: false, description: "Stop using this key." });
});

test("numeric enums inside arrays, unions and references are decoded back to numbers", async () => {
  const { findNumericEnumPaths } = await import("../google-schema.js");
  const code = { type: "integer", enum: [301, 302] };
  const schema = { type: "object", $defs: { code }, properties: {
    list: { type: "array", items: code },
    either: { anyOf: [{ type: "null" }, { type: "object", properties: { code } }] },
    shared: { $ref: "#/$defs/code" },
    untyped: { enum: [1, 2] },
  } };
  const paths = findNumericEnumPaths({ schema });
  assert.deepEqual(paths, ["list.[]", "either.code", "shared", "untyped"]);
  assert.deepEqual(coerceNumericEnumStringsToNumbers({ input: { list: ["301", "302"], either: { code: "301" }, shared: "302", untyped: "1" }, paths }),
    { list: [301, 302], either: { code: 301 }, shared: 302, untyped: 1 });
});

test("sanitizeGoogleSchema resolves other local pointers and keeps the fields of an allOf", () => {
  const schema = { type: "object", definitions: { id: { type: "string" } }, properties: {
    a: { $ref: "#/definitions/id" },
    b: { $ref: "#/properties/a" },
    c: { allOf: [{ type: "object", properties: { x: { type: "string" } }, required: ["x"] }, { properties: { y: { type: "number" } }, required: ["y"] }] },
  } };
  assert.deepEqual(sanitizeGoogleSchema({ schema }), { type: "object", properties: {
    a: { type: "string" },
    b: { type: "string" },
    c: { type: "object", properties: { y: { type: "number" }, x: { type: "string" } }, required: ["x", "y"] },
  } });
});

test("sanitizeGoogleSchema stops expanding a type that contains itself through allOf", () => {
  const out: any = sanitizeGoogleSchema({ schema: {
    $defs: { node: { type: "object", properties: { child: { allOf: [{ $ref: "#/$defs/node" }] } } } },
    type: "object",
    properties: { root: { $ref: "#/$defs/node" } },
  } });
  assert.match(JSON.stringify(out), /further nesting simplified/);
});

test("sanitizeGoogleSchema keeps the fields of an allOf member that is an alias or has its own siblings", () => {
  const out: any = sanitizeGoogleSchema({ schema: {
    $defs: {
      base: { type: "object", properties: { x: { type: "string" } }, required: ["x"] },
      alias: { $ref: "#/$defs/base" },
    },
    allOf: [{ $ref: "#/$defs/alias", properties: { y: { type: "number" } }, required: ["y"] }],
  } });
  assert.deepEqual(Object.keys(out.properties).sort(), ["x", "y"]);
  assert.deepEqual([...out.required].sort(), ["x", "y"]);
});

test("sanitizeGoogleSchema keeps both members' constraints on a property they share", () => {
  const out: any = sanitizeGoogleSchema({ schema: {
    allOf: [{ properties: { x: { type: "string" } } }, { properties: { x: { maxLength: 5 } } }],
  } });
  assert.deepEqual(out.properties.x, { type: "string", maxLength: 5 });
});

test("sanitizeGoogleSchema respects the depth budget for nested inline allOf members", () => {
  const schema = { type: "object", allOf: [{ allOf: [{ properties: { label: { type: "string" } } }] }] };
  assert.deepEqual(sanitizeGoogleSchema({ schema }, { maxRefDepth: 1 }), { type: "object" });
  assert.deepEqual(sanitizeGoogleSchema({ schema }, { maxRefDepth: 2 }), {
    type: "object", properties: { label: { type: "string" } },
  });
});
