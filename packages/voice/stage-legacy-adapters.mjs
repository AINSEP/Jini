import { cp } from "node:fs/promises";

const source = new URL("../voice-macos/src/", import.meta.url);
const destination = new URL("./src/", import.meta.url);

// Legacy imports and the Swift asset ship for one release without downloading
// the adapter package. Both packages compile the same canonical adapter source.
await Promise.all(["desktop", "macos"].map(directory => cp(
  new URL(directory, source),
  new URL(directory, destination),
  {
    recursive: true,
    filter: path => !path.endsWith("__tests__"),
  },
)));
