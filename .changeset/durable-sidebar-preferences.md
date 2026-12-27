---
"@jini-ai/admin": minor
---

Sidebar customization accepts `durable: true`: a change shows only after `SidebarPreferencesPort.save`
resolves, and a failed save leaves the sidebar as it was. The default is unchanged.
