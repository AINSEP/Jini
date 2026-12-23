---
"@jini-ai/agent-plugins": minor
---

Installed plugins are no longer re-read on every call. An unchanged package is walked once per
process (each listing still reads the directories, so installs, removals and edited manifests made
by another process are seen), concurrent callers share one read, and a failed read is not kept.
Listing or resolving one plugin reads only that plugin's folder.

New on the lifecycle: `setAgentPluginsEnabled` applies many on/off decisions from one listing and
writes only the ones that change something; `listInstalledAgentPluginsWithState` returns installed
plugins with their verdict; `isAgentPluginEnabled` reads only the activation record; and
`readAgentPluginsRevision` is a cheap cross-process value that changes when installed or switched
plugins do (for the workspace or for one scope), and with installed skills when the host passes their folders as `skillRoots`.

`listInstalledAgentPluginNames` returns ids and verdicts without reading a manifest or guide. It and
`listInstalledAgentPluginsWithState` take `pluginId` (look up one) and `enabledOnly` (off plugins are
not read). `findTrustedPluginPackages` takes `listed`, the unnarrowed result of
`listInstalledAgentPluginsWithState`, to judge it without listing the disk again.

`seedBundledAgentPlugins` takes `pruneSupersededBundled` (off by default) to remove earlier builds'
revisions of bundled plugins. A copy is removed only when its files still pack to its own digest, so
edited and user-installed copies stay, as does everything for a plugin with an unfinished update.

Seeding no longer reads, hashes and packs a bundled plugin when neither its shipped folder nor its
published copy changed since the last start, judged by a stat stamp of every file in both. Inside an
`.asar` archive it always packs unless the host passes `sourceVersion`, which must change whenever the
shipped files do.
