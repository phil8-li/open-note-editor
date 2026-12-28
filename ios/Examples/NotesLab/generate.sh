#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export MOBILEUI_PACKAGE_PATH="${MOBILEUI_PACKAGE_PATH:-../../../open-design-system}"

cd "$SCRIPT_DIR"

if [[ ! -f "$MOBILEUI_PACKAGE_PATH/Package.swift" ]]; then
  echo "ERROR: MobileUI package not found at '$MOBILEUI_PACKAGE_PATH'." >&2
  echo "Set MOBILEUI_PACKAGE_PATH (e.g. ../../../../open-design-system for sibling checkouts)." >&2
  exit 1
fi

if ! command -v xcodegen >/dev/null 2>&1; then
  echo "ERROR: xcodegen is required. Install it with 'brew install xcodegen'." >&2
  exit 1
fi

xcodegen generate --spec project.yml --project "$SCRIPT_DIR"
