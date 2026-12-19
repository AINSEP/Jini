const mode = process.argv[2];
if (mode === "worker") {
  // The worker only needs the watchdog before it can announce its readiness.
  const { watchParentAndExit } = await import("../src/process/parent-watchdog.ts");
  watchParentAndExit();
  console.log(process.pid);
  setInterval(() => {}, 1000);
} else {
  // Avoid loading unrelated process utilities in every fixture process.
  const { launchChild } = await import("../src/process/launch.ts");
  const args = mode === "node"
    ? ["--import", import.meta.resolve("tsx"), import.meta.filename, "worker"]
    : ["-e", "process.on('SIGTERM', () => {}); console.log(process.pid); setInterval(() => {}, 1000)"];
  const launched = launchChild({ command: process.execPath, args, stdio: ["ignore", "inherit", "inherit"] }, {
    wrapper: mode === "wrap" || (mode === "sibling" && "sibling"),
  });
  launched.child.once("error", error => { throw error; });
  if (mode === "exit") process.once("message", () => process.exit(0));
}
