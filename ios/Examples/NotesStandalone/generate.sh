#!/bin/sh
# Writes NotesStandalone.xcodeproj from project.yml. Needs XcodeGen: https://github.com/yonaskolb/XcodeGen
set -eu
cd "$(dirname "$0")"
command -v xcodegen >/dev/null 2>&1 || { echo "Install XcodeGen first: brew install xcodegen" >&2; exit 1; }
xcodegen generate --spec project.yml
