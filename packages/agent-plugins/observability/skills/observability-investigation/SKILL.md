---
name: observability-investigation
version: 0.1.0
last_updated: 2026-12-23
description: Use when the user asks why the app is slow, failing, crashing, freezing, using much memory or falling behind on background work, or how to send its figures to a monitoring service. Covers which read tool answers which question, how to read typical and slow figures, when a figure or an error group is too weak to trust, and how a person sets up export.
---

# Skill: Investigate with recorded data

The app records timings, errors, crashes, freezes, memory and processor use, background jobs, AI
runs and page speed in a file on its own machine. You read it with read-only tools. You do not need
an outside monitoring service, and you should not guess at a cause before reading.

The tools you have are the source of truth. A tool that is not in your list means this app does not
offer that read; say so and use what is there.

## Which tool for which question

| The question | Start with | Then |
|---|---|---|
| What is slow? | `observability_read_timings` | `observability_read_slowest` for single cases |
| Where did one slow request spend its time? | `observability_read_slowest` | `observability_read_trace_spans` with its trace id |
| What is failing? | `observability_read_error_groups` | `observability_read_error_occurrences` with a `groupId` |
| What was error `ERR-…`? | `observability_read_error` with its `errorId` | |
| It closed or restarted by itself | `observability_read_crashes` | `observability_read_launches` |
| It hangs or stops responding | `observability_read_freezes` | `observability_read_resource_samples` around that time |
| Is memory or processor use high? | `observability_read_resource_series` | `observability_read_resource_samples` for exact readings |
| Is a process leaking memory? | `observability_read_process_memory` | `observability_read_resource_series` for when it grew |
| Background work is late or stuck | `observability_read_job_totals` | `observability_read_jobs` |
| An agent or model is slow or uses many tokens | `observability_read_ai_totals` | `observability_read_ai_runs` |
| Start-up is slow | `observability_read_startup_steps` | |
| Compare two versions or commits | `observability_compare_versions` | Review both sample counts and check whether either range was truncated. |
| Pages load or respond slowly | `observability_read_page_paint_totals` | `observability_read_page_paints` |
| What did one operation save? | `observability_read_examples` with its kind and name | |
| Is anything sent to another service? | `observability_read_export_status` | |
| Did anything go unrecorded? | `observability_read_losses` | |
| Is something looping or running away? | `observability_read_warnings` | the read for that cause |

For the text of server log lines, use `system_read_server_logs` if you have it.

## Read in this order

1. Fix the time range first. Without `sinceIso` only the last 24 hours are read. For "after the
   update" or "since Monday", pass ISO-8601 times.
2. Read the totals or groups before single rows. Totals say what matters; single rows say why.
3. Compare the same read before and after the change the user names.
4. If `recording` is `false`, nothing is being saved yet. Say that. An empty result then says nothing
   about the app's health.
5. If a result says it was cut off, narrow the range or filter before counting anything.

## What the figures mean

- **Typical** (`p50`): half the cases were faster than this.
- **Slow** (`p95`): one case in twenty was slower. This is what people notice.
- **Slowest 1%** (`p99`) and the maximum: rare cases. One stall can set them.
- Work that is still running is not counted, so something that never finishes does not show as slow.
  Look for it in freezes, stuck jobs and crashes.
- `null` means not known. It never means zero.

Rank by the slow figure and weigh it by the count: a 200 ms request called 10,000 times can matter
more than a 5 second one called twice.

## When not to trust a figure

- **Few samples.** Under about 20 cases, the slow and slowest figures are really single cases. Say
  how many there were and do not call it a trend.
- **Rough error groups.** A group with `groupedBy: "operation"` was grouped only by what was being
  done, because the error gave nothing better. It can hold two different faults. Read its
  occurrences before you say it is one bug.
- **Missing text.** The app may save no message text. A `null` message is a setting, not an error.
- **Crashes without facts.** A process killed from outside, or one that ran no crash handler, leaves
  a crash with no error type. That it ended is known; why is not. Closing an app by force, or
  restarting it without a clean stop, can leave such a record too.

State what you read, what it shows and what it does not show. Name the time range.

## Other tools

- `observability_run_self_test` saves a made-up error on this machine and checks that it can be read
  back with its secret and email masked. It sends nothing outside, so it says nothing about an outside
  provider. `not_checked` means no message text is saved, so masking was not proven. Use it only when
  the user asks to test.
- `observability_clear_trace` deletes recorded data and cannot be undone. The app asks the person to
  approve it. Never clear to "start fresh" unless they asked for it.
- `observability_read_warning_settings` shows when the app warns about work that does not stop, and
  whether these warnings are on.
- `observability_change_warning_settings` changes those limits, or turns the warnings on or off.
  Change a setting only when the user asks, and say what you changed.

## Setting up export

Export is off until a person turns it on. You cannot turn it on with these tools.

1. The app's code must pass an exporter to its observability server. Without one, nothing can be
   sent and the export status is empty.
2. A person fills in the export settings where the app offers them: the service's address, the name of a
   stored secret, what to send (spans, metrics, errors) and which AI details may leave (model, tool
   names, tokens).
3. Never ask for a secret in chat and never put one in a setting. Settings hold the secret's name.
   An address with a user name, password, query string or fragment is refused.
4. Errors go with their message and stack, with keys, email addresses, phone numbers and home folder
   paths masked. A library that quotes something a person typed in its own error message still has
   that text sent. Prompts, replies and cost are never sent (a Langfuse adapter is the exception, see the next item).
   Everything else is names and numbers,
   and the name of the agent always goes with AI work.
5. A service that records AI conversations, such as Langfuse, is a separate choice. It sends cost, and
   prompts and replies when the app captures everything. Say so before anyone chooses it.
6. Check the result with `observability_read_export_status`: the last attempt, the host, the error
   class and how many records were dropped.
