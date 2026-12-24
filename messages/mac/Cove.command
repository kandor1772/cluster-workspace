#!/bin/bash
set -eu
export PATH="$HOME/.local/bin:/opt/homebrew/bin:$PATH"
cd "$HOME/Desktop/Projects/cluster-workspace"
printf '\n  Cove  /  Mac project  ·  %s\n\n' "$PWD"
exec "$HOME/.local/bin/cove"
