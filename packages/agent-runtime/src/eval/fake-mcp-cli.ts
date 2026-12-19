#!/usr/bin/env node
import process from "node:process";
import { runFakeMcpServer } from "./fake-mcp.js";

const argv = process.argv.slice(2);
function flag(name: string): string | undefined {
  const offset = argv.indexOf(name);
  return offset < 0 ? undefined : argv[offset + 1];
}

const logFile = flag("--log");
runFakeMcpServer({ input: process.stdin, output: process.stdout }, {
  ...(logFile === undefined ? {} : { logFile }),
  tools: Number(flag("--tools") ?? 0),
  describeLong: argv.includes("--describe-long"),
});
