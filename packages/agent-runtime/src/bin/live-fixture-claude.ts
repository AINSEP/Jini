#!/usr/bin/env node
import { pathToFileURL } from 'node:url';
import { runClaudeFixture } from '../live-fixture/claude.js';

const entry = process.argv[1];
const isMainModule = entry && import.meta.url === pathToFileURL(entry).href;
if (isMainModule) await runClaudeFixture(process.argv.slice(2), process.env.JINI_LIVE_FIXTURE_SCRIPT);
