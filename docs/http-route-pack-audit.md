# HTTP route pack audit

| Family | Shared implementation |
| --- | --- |
| Chat and model proxy | The daemon exports `chatPaneRoutes` for host composition. The server mounts provider streams through the `modelProxy` feature with host-supplied providers. |
| Artifact delivery | The daemon provides run media and chat attachment routes. A general-purpose HTTP route pack for the artifact store is still missing. |
| Terminal | The server's `terminal` feature mounts terminal session and stream routes. |
| Memory | The server's `memory` feature mounts memory routes backed by host-supplied storage. |
| Automation and routines | The server's `routines` feature mounts schedule, occurrence and run control routes. |
| Editor and host tools | The server's `hostTools` feature mounts editor discovery and workspace resource opening. |

This inventory describes available route packs. Individual hosts choose which ones to mount.
