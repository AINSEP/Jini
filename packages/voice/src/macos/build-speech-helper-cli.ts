#!/usr/bin/env node
/** The `jini-voice-build-speech-helper <output path>` command an app runs while packaging. */
import path from "node:path";
import { buildUniversalSpeechHelper } from "./build-speech-helper.js";

const [output] = process.argv.slice(2);
if (output === undefined) {
  process.stderr.write("Usage: jini-voice-build-speech-helper <output path>\n");
  process.exitCode = 1;
} else {
  // A failed compile rejects, which ends the process non-zero with the compiler's own output.
  await buildUniversalSpeechHelper({ outputPath: path.resolve(output) });
}
