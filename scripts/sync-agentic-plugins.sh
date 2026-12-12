#!/usr/bin/env bash
set -euo pipefail

if [[ -z "${ADS_TOOLKIT_ROOT:-}" ]]; then
  echo 'Set ADS_TOOLKIT_ROOT to the toolkit checkout that contains agentic-plugins/.' >&2
  exit 1
fi

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
updater="$ADS_TOOLKIT_ROOT/framework/operations/scripts/update_agentic_plugins.py"
if [[ ! -f "$updater" ]]; then
  echo 'ADS_TOOLKIT_ROOT does not contain the agentic plugin updater.' >&2
  exit 1
fi

# Keep the toolkit revision explicit so reviewers can reproduce the refresh.
# See the agent-plugins README for the original extraction safeguards.
ref="$(cat "$root/scripts/agent-plugins/toolkit-ref")"
exec python3 "$updater" "$@" \
  --ads-ref "$ref" \
  --overlay-dir "$root/scripts/agent-plugins/overlays" \
  --host-skills-dir "$root/scripts/agent-plugins/host-skills" \
  --out-root "$root/packages/agent-plugins" \
  --forbid-host-name Jini --forbid-host-name Jenzi --forbid-host-name Tovu --forbid-host-name AINSEP
