#!/usr/bin/env node
import { createNodeTranslationCheckPorts } from './i18n-check-node.js';
import { runTranslationCheckCli } from './i18n-check.js';

const ports = createNodeTranslationCheckPorts({ write: ({ text }) => { process.stdout.write(`${text}\n`); } });
process.exitCode = await runTranslationCheckCli({ argv: process.argv.slice(2), ports });
