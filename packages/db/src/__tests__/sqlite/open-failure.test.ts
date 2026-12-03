import Database from "better-sqlite3";
import { expect, onTestFinished, test, vi } from "vitest";
import { openSqliteConnection } from "../../sqlite/index.js";

const pragmas = ["journal_mode = WAL", "busy_timeout = 5000", "foreign_keys = ON"];

test.each([0, 1, 2])("a failure at pragma %i closes the partially configured connection exactly once", failedAt => {
  const client = new Database(":memory:");
  onTestFinished(() => { if (client.open) client.close(); });
  const failure = new Error("pragma refused");
  const applied: string[] = [];
  const pragma = client.pragma.bind(client);
  vi.spyOn(client, "pragma").mockImplementation(source => {
    applied.push(source);
    if (applied.length === failedAt + 1) throw failure;
    return pragma(source);
  });
  const close = vi.spyOn(client, "close");
  expect(() => openSqliteConnection({ filePath: ":memory:", open: () => client }, { pragmas })).toThrow(failure);
  expect(applied).toEqual(pragmas.slice(0, failedAt + 1));
  expect(close).toHaveBeenCalledTimes(1);
  expect(client.open).toBe(false);
});

test("successful configuration preserves caller pragma order and transfers ownership", () => {
  const client = new Database(":memory:");
  onTestFinished(() => { client.close(); });
  const applied: string[] = [];
  const pragma = client.pragma.bind(client);
  vi.spyOn(client, "pragma").mockImplementation(source => { applied.push(source); return pragma(source); });
  const close = vi.spyOn(client, "close");
  expect(openSqliteConnection({ filePath: ":memory:", open: () => client }, { pragmas })).toBe(client);
  expect(applied).toEqual(pragmas);
  expect(close).toHaveBeenCalledTimes(0);
  expect(client.open).toBe(true);
});

test("a close failure does not conceal the original pragma failure", () => {
  const client = new Database(":memory:");
  const close = client.close.bind(client);
  onTestFinished(() => { close(); });
  const failure = new Error("pragma refused");
  vi.spyOn(client, "pragma").mockImplementation(() => { throw failure; });
  const attemptedClose = vi.spyOn(client, "close").mockImplementation(() => { throw new Error("close refused"); });
  expect(() => openSqliteConnection({ filePath: ":memory:", open: () => client }, { pragmas })).toThrow(failure);
  expect(attemptedClose).toHaveBeenCalledTimes(1);
});

test("a failed recovery never opens a connection", () => {
  const failure = new Error("recovery refused");
  const open = vi.fn(() => new Database(":memory:"));
  expect(() => openSqliteConnection({ filePath: "stopped.db", open }, { recover: () => { throw failure; } })).toThrow(failure);
  expect(open).toHaveBeenCalledTimes(0);
});
