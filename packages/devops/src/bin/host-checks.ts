#!/usr/bin/env node
import { runHostCheckCli } from '../host-checks/cli.js'

process.exitCode = await runHostCheckCli(process.argv.slice(2))
