#!/usr/bin/env node
import { pathToFileURL } from 'node:url';
import { runCodexFixture } from '../live-fixture/codex.js';

const entry = process.argv[1];
const isMainModule = entry && import.meta.url === pathToFileURL(entry).href;
if (isMainModule) await runCodexFixture(process.argv.slice(2), process.env.JINI_LIVE_FIXTURE_SCRIPT);
