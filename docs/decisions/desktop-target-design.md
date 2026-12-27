# Desktop target design

**Status** Proposed.

Add Desktop beside Web and Phone in the target selector. Selecting it shows the same project and revision in a desktop window. Keep the active target in the project UI preference, with Web as the default for existing projects.

- **Preview** opens or focuses one local desktop window per project. It loads the current development renderer using the existing desktop host. Show launch progress, connection failures and a retry action in the target panel. Closing the window stops its preview session without changing the project or the other targets.
- **Build** packages a selected revision of the renderer and its declared runtime assets for the host operating system. Show the target platform, architecture and artifact location. Launching an unsigned local build depends on the operating system's normal policy. Signing credentials and release distribution are separate owner decisions.
- **UI** reuses the renderer's layout, navigation and accessibility behavior. The native shell owns its window controls and the host owns native capabilities. Serve production content from the packaged build and expose only the explicitly configured native ports, using the desktop host's existing navigation policy.

Use the existing Electron adapter for the first implementation candidate. It already shares the web renderer and provides window lifecycle and navigation policy. A Tauri wrapper would also share the renderer but would require a new host integration. Native React renderers would introduce a separate UI compatibility and testing surface. Revisit the wrapper choice if the first project needs native rendering, distribution constraints or device integrations the existing adapter cannot meet.

Before implementation, confirm the initial operating systems and architectures and the first project whose desktop flows will be used for acceptance. Verify preview launch and recovery, keyboard navigation, resizing, and offline launch of a packaged artifact in a real window on each supported platform.
