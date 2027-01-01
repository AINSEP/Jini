# Playground control checks

The unchanged playground passed 60 Vitest checks and 14 Chromium checks. The first install attempt used an unsupported pnpm major. The pinned pnpm version installed and built all workspace projects. The browser ran headless and muted against loopback Vite and daemon servers with real SQLite files. All CLI processes used the repository fixtures with an empty home.

## Repeating the regressions

1. Build the workspace. Supply Playwright and set `CHROMIUM_PATH` to the browser executable.
2. Start the example daemon with a fresh home and disposable playground data. Use a PATH containing Node and two fixture wrappers called `codex` and `claude`. Each wrapper runs Node on the matching built `live-fixture-<name>.js` in the agent-runtime package with all arguments forwarded. Do not include other CLI installations or vendor credentials. The fixture's default reply is part of the retry assertion.
3. Start the example Vite development server on loopback port 4173. The daemon and relay use ports 4317 and 4318. From the example folder run `node --test e2e/playground.live.mjs e2e/provider.live.mjs`. The provider fixture starts its own server and records successful acceptance in a temporary SQLite database. It does not save the key itself.
4. The ordinary package suite is separate. Run it with `JINI_REQUIRE_BROWSER_TESTS=1` and the same Chromium binary.

## Scenario record

The run covered 151 scenario executions. These comprise 84 matrix cases, 32 committed browser tests, 21 additional interaction checks, four empty-agent checks, four Tab-driven sequences and six further checks of chat handles and navigation. The two hidden controls cases at phone width are the outstanding matrix failures. Reruns and the package suites are excluded from this total.

Each column below represents a separate Chromium context. A pass means the stated actions and observed outcomes passed. It does not imply every control was retested after reload. Reload assertions are in the live regression file. Large used 120 new tasks. Slow delayed agent discovery by 900 ms. Keyboard used keyboard activation of located controls. Four additional runs used Tab and keystrokes alone for agent and effort, folder, chat send and recall, and task creation through signup.

| Scenario | Light | Dark | Keyboard | Large | Slow | 375 px |
|---|---|---|---|---|---|---|
| Switch projects and check the heading | Pass | Pass | Pass | Pass | Pass | Hidden |
| Toggle preview tasks, add task and note, return to list | Pass | Pass | Pass | Pass | Pass | Hidden |
| Escape from picker, rescan and switch both agents | Pass | Pass | Pass | Pass | Pass | Pass |
| Select the model menu entries and read the trigger | Pass | Pass | Pass | Pass | Pass | Pass |
| Select the effort menu entries and read the trigger | Pass | Pass | Pass | Pass | Pass | Pass |
| Dismiss and set working directory | Pass | Pass | Pass | Pass | Pass | Pass |
| Type spaces, upload, open preview, dismiss and remove | Pass | Pass | Pass | Pass | Pass | Pass |
| Empty submit, toggle tasks, add rows and open chat | Pass | Pass | Pass | Pass | Pass | Pass |
| Navigate all lab views and cancel signup | Pass | Pass | Pass | Pass | Pass | Pass |
| Review each claim, submit, verify receipt and cancel | Pass | Pass | Pass | Pass | Pass | Pass |
| Two daemon acknowledgements and return link | Pass | Pass | Pass | Pass | Pass | Pass |
| Register, refresh and unregister both optional tools | Pass | Pass | Pass | Pass | Pass | Pass |
| Counter, height, restart and teardown | Pass | Pass | Pass | Pass | Pass | Pass |
| Radios, checklist, local form delivery and confirmation cancel | Pass | Pass | Pass | Pass | Pass | Pass |

**Appearance** — `playground-375.png` shows the chat alone at 375 px, with the second suggestion cut off and no workspace rail or sample preview.

The supplementary checks covered copying, picker keyboard navigation, multiline send, new thread, all four suggestions, the five widget protocol test buttons, all four widget modes, two return or navigation links, form cancellation and the local confirmation callback. Protocol checks on the test buttons observed a change in the host log. They did not verify every message payload. Four more checks started without any installed agents and exercised rescan and disabled Send in each chat pane. Two offline checks interrupted upload and send. A third exercised Retry after reconnecting. These offline cases are included in the committed tests.

The DOM driver also filled the draft, set a folder, opened the agent dialog, triggered rescan and selected model and effort through handles. A separate check followed the WebMCP return link. The model fixture offered 22 model choices. The choices available to a particular account can differ.

The composer fixture uses the real chat pane and a fake voice input source. It exercises short Space, a hold followed by release, denied capture and a microphone that never opens. The main example does not mount the microphone accessory. API setup is disabled there. The separate credential fixture uses the shared card, form and sandbox host with a local provider. Neither fixture establishes behavior for a real device or account.

## Root cause record

Each row traces the observed failure back through the behavior that produced it. The last column names the regression coverage.

| Symptom | Immediate cause | Why it happened | Missing behavior | Root cause and repair | Regression |
|---|---|---|---|---|---|
| Duplicate tasks toggled together | Toggle matched both rows | Both rows had the same ID | Titles collapse during normalization | The ID generator assumed uniqueness. Allocate a free suffix in the state update. | Repeated and punctuation-equivalent titles |
| Add and Save did nothing | No submit event fired | Sandboxed browser blocked submission | The handlers waited for the native default | Handle activation before default submission, including Enter. | Both preview forms |
| Reload reset task, signup and claim state | Components remounted from constants | No tab snapshot existed | Drafts and submitted values only lived in React | Persist and validate the controlled models separately from protected fields. | List, signup and receipt reloads |
| Disabled submit gave no reason | Existing errors stayed hidden | Only submission exposed errors | Invalid forms cannot submit | Show the existing errors on edits. | Short and corrected justification |
| Text vanished when switching panes | The draft cache had no entry | Writes lacked an identity | The example supplied no conversation scope | Assign a stable scope to each project and lab. | Project switch and three lab reloads |
| Runtime and folder reset | Fixed defaults were reapplied | Changes never reached storage | The host did not use change callbacks | Remember selections in the tab per pane. | Agent, model, effort and folder reloads |
| Preview navigation lost edits | Each page loaded static markup | List edits were DOM-only | The isolated frame lacks tab storage | Exchange list snapshots with the owning preview and use tab storage directly when standalone. | Navigate both lists and reload |
| A quick second greeting failed | The relay returned 404 | There was no waiting reader | Streaming the previous response left a gap | Queue incoming actions for active runs as well as readers. | Five Enter presses |
| Staged file disappeared | Attachment caching was inactive | The host could not confirm pending references | No validation adapter was wired | Check supplied references against pending uploads before restoring them. | Upload and reload |
| Escape from Set did nothing | The field handler never ran | Focus moved to its sibling | Keyboard handling belonged to one child | Handle Escape at the folder dialog and use its existing focus restoration. | Tab to Set, Escape and focus |
| Browser reported undelivered resize notifications | Transcript resized during observation | Composer height changed its padding | The observer watched the inner content box | Observe the viewport border box and follow padding updates independently. | Mount, multiline editing and window error capture |
| Reload logged a stream error | Chromium interrupted the old connection | The bridge still treated it as current | React cleanup did not run on full reload | Close the lab bridge before navigation and reconnect on cached return. | Check the departing document’s console on reload |

## Keyboard and handle coverage

Enter activates buttons and submits ordinary inputs. Shift+Enter inserts a newline. Control+Enter sent a fixture turn. ArrowUp and ArrowDown recalled and restored the draft. Space toggled checkboxes and inserted ordinary spaces. Tab, Shift+Tab, Home, End, ArrowUp, ArrowDown and Escape were exercised in the picker. Escape was also checked in the folder and attachment dialogs. Native platform shortcuts outside Chromium on Linux were not checked.

The scoped DOM driver found and operated the task, signup, claim, receipt and navigation handles in `playground.live.mjs`. Browser role checks covered other surfaces. Some controls have no dedicated agent handle, including the project rail, suggestion buttons, chat toggles, WebMCP controls and embedded widget controls. Protected fields and human-only actions were not operated through an assistant. Conditional approval cards and provider-specific flows outside these fixtures are not covered.

## Playwright inventory

The following observed accessible roles and names include dynamic menu options. Repeated background controls are listed under their first screen. A disabled state records the moment of discovery. Delete became available after initialization and was exercised against the example callback. The file input and its button both appear as Attach files. Hidden fields are omitted.

### Starter Site

- button "Starter Site Browser project ›"
- button "Bug Hunt Test project ›"
- link "PROTOCOL LAB A2UI surface →"
- button "New thread"
- button "Copy message"
- button "Inspect this project and suggest one useful improvement."
- button "Add a filter for completed items while preserving the visual style."
- textbox "Ask Jini about Starter Site…"
- button "Attach files"
- button "Attach files"
- button "Working directory: sample folder"
- button "Choose agent"
- button "Model: GPT 5.6 Terra"
- button "Reasoning: Medium"
- button "Send" [disabled]

### Bug Hunt

- button "Starter Site Browser project ›"
- button "Bug Hunt Test project ›"
- link "PROTOCOL LAB A2UI surface →"
- button "New thread"
- button "Copy message"
- button "Run the tests, explain the failure, and fix only the bug."
- button "Review the cart calculation for edge cases without changing its API."
- textbox "Ask Jini about Bug Hunt…"
- button "Attach files"
- button "Attach files"
- button "Working directory: sample folder"
- button "Choose agent"
- button "Model: GPT 5.6 Terra"
- button "Reasoning: Medium"
- button "Send" [disabled]

### Sunday list

- link "Notes →"
- textbox "New task"
- button "Add"
- checkbox "Make coffee slowly" [checked]
- checkbox "Water the window plants"
- checkbox "Sketch one new idea"

### Notes

- link "← Sunday list"
- textbox "Note title"
- button "Save"

### Agent picker

- dialog "Choose agent"
- button "Use Local CLI active"
- button "Use API · BYOK not configured" [disabled]
- radio "Claude Code · 2.1.358"
- radio "Codex CLI · 0.200.0" [checked]
- button "Rescan PATH"

### Model

- menu "Model"
- menuitemradio "GPT-6.3 Astra" [checked]
- menuitemradio "GPT-6.2 Sol"
- menuitemradio "GPT-6.2 Astra"
- menuitemradio "GPT-6.1 Sol"
- menuitemradio "GPT-6.1 Terra"
- menuitemradio "GPT-6 Sol"
- menuitemradio "GPT-6 Luna"
- menuitemradio "GPT 6 Astra"
- menuitemradio "GPT 5.6 Sol"
- menuitemradio "GPT 5.6 Terra"
- menuitemradio "GPT 5.6 Luna"
- menuitemradio "GPT 5.5"
- menuitemradio "GPT 5.4"
- menuitemradio "GPT 5.4 Mini"
- menuitemradio "GPT 5.3 Codex"
- menuitemradio "GPT 5.2"
- menuitemradio "GPT 5.1"
- menuitemradio "GPT 5.1 Codex Mini"
- menuitemradio "GPT 5 Codex"
- menuitemradio "GPT 5"
- menuitemradio "O3"
- menuitemradio "O4 Mini"

### Reasoning

- menu "Reasoning"
- menuitemradio "Low"
- menuitemradio "Medium"
- menuitemradio "High"
- menuitemradio "XHigh"

### Working directory

- dialog "Working directory"
- textbox "Working directory path"
- button "Set"

### Staged file

- button "Open sample.txt": sample.txt 6 B
- button "Remove sample.txt"

### File preview

- button "Open sample.txt": sample.txt 6 B
- button "Remove sample.txt"
- dialog "sample.txt preview"
- button "Close"

### Agent lab

- button "Task list"
- button "Signup form"
- button "Signup summary"
- button "1 · Expense queue"
- button "2 · Claim form"
- button "3 · Receipt"
- link "← Playground"
- link "Plain HTML sample →"
- button "Signup form →"
- button "Expense queue →"
- textbox "New item"
- button "Add"
- checkbox "Draft the release notes"
- checkbox "Review the open pull request" [checked]
- checkbox "Water the window plants"
- textbox "Password"
- button "Show workspace chat"

### Lab chat

- button "New thread"
- button "Copy message"
- textbox "Ask about this page…"
- button "Attach files"
- button "Attach files"
- button "Working directory: sample folder"
- button "Choose agent"
- button "Model: Claude Sonnet 4.6"
- button "Reasoning: High"
- button "Send" [disabled]
- button "Hide workspace chat" [expanded]

### signup-form

- button "Task list"
- button "Signup form"
- button "Signup summary"
- button "1 · Expense queue"
- button "2 · Claim form"
- button "3 · Receipt"
- textbox "Full name"
- textbox "Work email"
- combobox "Role"
- option "Choose one…" [selected]
- option "Engineer"
- option "Designer"
- option "Manager"
- textbox "Team size"
- textbox "Anything else?"
- checkbox "Send me product updates"
- textbox "Choose a password"
- textbox "Card number"
- button "Create workspace"
- button "Cancel"
- button "Show workspace chat"

### submission

- button "Task list"
- button "Signup form"
- button "Signup summary"
- button "1 · Expense queue"
- button "2 · Claim form"
- button "3 · Receipt"
- button "← Back to tasks"
- button "Show workspace chat"

### expense-queue

- button "Task list"
- button "Signup form"
- button "Signup summary"
- button "1 · Expense queue"
- button "2 · Claim form"
- button "3 · Receipt"
- button "Review"
- button "Review"
- button "Review"
- button "Show workspace chat"

### expense-form

- button "Task list"
- button "Signup form"
- button "Signup summary"
- button "1 · Expense queue"
- button "2 · Claim form"
- button "3 · Receipt"
- textbox "Vendor"
- textbox "Amount before tax"
- combobox "Category"
- option "Choose one…" [selected]
- option "Equipment"
- option "Travel"
- option "Catering"
- textbox "Justification"
- textbox "Corporate card number"
- textbox "Approval PIN"
- button "Submit claim" [disabled]
- button "Cancel"
- button "Show workspace chat"

### expense-receipt

- button "Task list"
- button "Signup form"
- button "Signup summary"
- button "1 · Expense queue"
- button "2 · Claim form"
- button "3 · Receipt"
- button "← Back to the queue"
- button "Show workspace chat"

### A2UI

- link "← Back to Playground"
- button "Say hello"

### WebMCP

- link "← Playground"
- link "Agent lab (page.* verbs) →"
- button "Refresh"
- button "Register ephemeral tool"
- button "Register late tool"
- button "Show WebMCP lab chat"

### MCP Apps

- link "← Playground"
- combobox "Mode"
- option "normal" [selected]
- option "no-initialized"
- option "call-before-init"
- option "never-respond-teardown"
- button "Restart session"
- button "Send ui/resource-teardown"
- button "Show MCP Apps chat"

### Counter

- button "Decrement": −
- button "Increment": +
- button "Toggle a taller panel to trigger a real size-changed notification via the SDK's autoResize": Toggle tall panel
- button "Post malformed: missing \"jsonrpc\" field"
- button "Post malformed: object-typed \"id\""
- button "Post well-formed request, unknown method"
- button "Spam 50x ui/notifications/size-changed synchronously"
- button "app.requestTeardown() (View-initiated)"

### Choice form

- radio "Draft"
- radio "Review"
- radio "Publish"
- checkbox "Email"
- checkbox "Slack"
- checkbox "SMS"
- button "Submit"
- button "Cancel"

### Confirmation

- button "Delete" [disabled]
- button "Cancel"

### Other observed states

- Send failure alert and Retry button
- Attachment failure alert
- No available code agents and Rescan PATH
- Show and Hide WebMCP lab chat, Ask about the notebook textbox
- Show and Hide MCP Apps chat, Ask me to open the widget textbox
- Unregister ephemeral tool and Unregister late tool
- Voice fixture Hold to talk button
- Provider fixture API key field and Save key button

## Handle inventory

The following table records the nearest tagged element for each visible control, including wrappers. A dash indicates no tag. Generated instance IDs are abbreviated to `ui`. This records discovery separately from the driver assertions. Repeated controls on a screen are listed once per role and handle.

| Surface | Control | Nearest handle |
|---|---|---|
| Workspace | Starter Site Browser project › | `—` |
| Workspace | Bug Hunt Test project › | `—` |
| Workspace | PROTOCOL LAB A2UI surface → | `—` |
| Workspace | New thread | `—` |
| Workspace | Copy message | `chat-message-welcome` |
| Workspace | Inspect this project and suggest one useful improvement. | `—` |
| Workspace | Add a filter for completed items while preserving the visual style. | `—` |
| Workspace | Ask Jini about Starter Site… | `ui-composer-draft` |
| Workspace | Attach files | `—` |
| Workspace | Attach files | `ui-composer-attach` |
| Workspace | Working directory: sample folder | `ui-composer-workdir` |
| Workspace | Choose agent | `ui-runtime-trigger` |
| Workspace | Model: GPT 5.6 Terra | `ui-runtime-model` |
| Workspace | Reasoning: Medium | `ui-runtime-reasoning` |
| Workspace | Send | `ui-composer-send` |
| Preview | Notes → | `link-notes` |
| Preview | New task | `new-task-input` |
| Preview | Add | `add-task-button` |
| Preview | Make coffee slowly | `task-make-coffee` |
| Preview | Water the window plants | `task-water-plants` |
| Preview | Sketch one new idea | `task-sketch-idea` |
| Models | GPT-6.3 Astra | `ui-runtime-model-option-h-4c96682dd87c192e` |
| Models | GPT-6.2 Sol | `ui-runtime-model-option-h-43efcc93cc82997a` |
| Models | GPT-6.2 Astra | `ui-runtime-model-option-h-a786349eb7e78b51` |
| Models | GPT-6.1 Sol | `ui-runtime-model-option-h-67ca7fc1ab606e5b` |
| Models | GPT-6.1 Terra | `ui-runtime-model-option-h-0c4e80d87dfb578f` |
| Models | GPT-6 Sol | `ui-runtime-model-option-gpt-6-sol` |
| Models | GPT-6 Luna | `ui-runtime-model-option-gpt-6-luna` |
| Models | GPT 6 Astra | `ui-runtime-model-option-gpt-6-astra` |
| Models | GPT 5.6 Sol | `ui-runtime-model-option-h-daad3a49581d2b53` |
| Models | GPT 5.6 Terra | `ui-runtime-model-option-h-7c93a7afd66878c7` |
| Models | GPT 5.6 Luna | `ui-runtime-model-option-h-2dbb829a261eb459` |
| Models | GPT 5.5 | `ui-runtime-model-option-h-1750f44ea34f54f5` |
| Models | GPT 5.4 | `ui-runtime-model-option-h-1750f34ea34f5342` |
| Models | GPT 5.4 Mini | `ui-runtime-model-option-h-260ad22974a15752` |
| Models | GPT 5.3 Codex | `ui-runtime-model-option-h-017d43f37c74fded` |
| Models | GPT 5.2 | `ui-runtime-model-option-h-1750ed4ea34f4910` |
| Models | GPT 5.1 | `ui-runtime-model-option-h-1750f04ea34f4e29` |
| Models | GPT 5.1 Codex Mini | `ui-runtime-model-option-h-95aaa8119ef102b5` |
| Models | GPT 5 Codex | `ui-runtime-model-option-gpt-5-codex` |
| Models | GPT 5 | `ui-runtime-model-option-gpt-5` |
| Models | O3 | `ui-runtime-model-option-o3` |
| Models | O4 Mini | `ui-runtime-model-option-o4-mini` |
| Effort | Low | `ui-runtime-reasoning-option-low` |
| Effort | Medium | `ui-runtime-reasoning-option-medium` |
| Effort | High | `ui-runtime-reasoning-option-high` |
| Effort | XHigh | `ui-runtime-reasoning-option-xhigh` |
| Folder | Working directory | `—` |
| Folder | Working directory path | `ui-composer-workdir-path` |
| Folder | Set | `ui-composer-workdir-set` |
| agent-lab | Task list | `lab-nav-agent-lab` |
| agent-lab | Signup form | `lab-nav-signup-form` |
| agent-lab | Signup summary | `lab-nav-submission` |
| agent-lab | 1 · Expense queue | `lab-nav-expense-queue` |
| agent-lab | 2 · Claim form | `lab-nav-expense-form` |
| agent-lab | 3 · Receipt | `lab-nav-expense-receipt` |
| agent-lab | ← Playground | `link-playground` |
| agent-lab | Plain HTML sample → | `link-starter-site` |
| agent-lab | Signup form → | `link-signup-form` |
| agent-lab | Expense queue → | `link-expense-queue` |
| agent-lab | New item | `new-item-input` |
| agent-lab | Add | `add-item-button` |
| agent-lab | Draft the release notes | `item-draft-release-notes` |
| agent-lab | Review the open pull request | `item-review-pull-request` |
| agent-lab | Water the window plants | `item-water-window-plants` |
| agent-lab | Make coffee | `item-make-coffee` |
| agent-lab | Password | `account-password-input` |
| agent-lab | Show workspace chat | `—` |
| signup-form | Full name | `signup-name-input` |
| signup-form | Work email | `signup-email-input` |
| signup-form | Role | `signup-role-select` |
| signup-form | Team size | `signup-team-size-input` |
| signup-form | Anything else? | `signup-notes-textarea` |
| signup-form | Send me product updates | `signup-newsletter-checkbox` |
| signup-form | Choose a password | `signup-password-input` |
| signup-form | Card number | `signup-card-input` |
| signup-form | Create workspace | `signup-submit-button` |
| signup-form | Cancel | `signup-cancel-button` |
| submission | ← Back to tasks | `summary-back-button` |
| expense-queue | Review | `claim-northwind-catering-review-button` |
| expense-queue | Review | `claim-atlas-hardware-review-button` |
| expense-queue | Review | `claim-blue-line-taxis-review-button` |
| expense-form | Vendor | `expense-vendor-input` |
| expense-form | Amount before tax | `expense-amount-input` |
| expense-form | Category | `expense-category-select` |
| expense-form | Justification | `expense-justification-textarea` |
| expense-form | Corporate card number | `expense-card-input` |
| expense-form | Approval PIN | `expense-pin-input` |
| expense-form | Submit claim | `expense-submit-button` |
| expense-form | Cancel | `expense-cancel-button` |
| expense-receipt | ← Back to the queue | `receipt-back-button` |
| webmcp-lab | ← Playground | `—` |
| webmcp-lab | Agent lab (page.* verbs) → | `—` |
| webmcp-lab | Refresh | `—` |
| webmcp-lab | Register ephemeral tool | `—` |
| webmcp-lab | Register late tool | `—` |
| webmcp-lab | Show WebMCP lab chat | `—` |
| a2ui-lab | ← Back to Playground | `—` |
| a2ui-lab | Say hello | `—` |
| mcpui-lab | Mode normal no-initialized call-before-init never-respond-teardown | `mcpui-lab-mode-select` |
| mcpui-lab | Restart session | `mcpui-lab-restart-button` |
| mcpui-lab | Send ui/resource-teardown | `mcpui-lab-teardown-button` |
| mcpui-lab | Show MCP Apps chat | `—` |
| mcpui-lab frame 0 | Decrement | `—` |
| mcpui-lab frame 0 | Increment | `—` |
| mcpui-lab frame 0 | Toggle a taller panel to trigger a real size-changed notification via the SDK's autoR | `—` |
| mcpui-lab frame 0 | Post malformed: missing "jsonrpc" field | `—` |
| mcpui-lab frame 0 | Post malformed: object-typed "id" | `—` |
| mcpui-lab frame 0 | Post well-formed request, unknown method | `—` |
| mcpui-lab frame 0 | Spam 50x ui/notifications/size-changed synchronously | `—` |
| mcpui-lab frame 0 | app.requestTeardown() (View-initiated) | `—` |
| mcpui-official-swap-lab frame 0 | Delete | `—` |
| mcpui-official-swap-lab frame 0 | Cancel | `—` |
| mcpui-official-swap-lab frame 1 | Draft | `—` |
| mcpui-official-swap-lab frame 1 | Review | `—` |
| mcpui-official-swap-lab frame 1 | Publish | `—` |
| mcpui-official-swap-lab frame 1 | Email | `—` |
| mcpui-official-swap-lab frame 1 | Slack | `—` |
| mcpui-official-swap-lab frame 1 | SMS | `—` |
| mcpui-official-swap-lab frame 1 | Submit | `mcpui-action-submit` |
| mcpui-official-swap-lab frame 1 | Cancel | `mcpui-action-cancel` |
