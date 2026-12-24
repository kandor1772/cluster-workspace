#!/bin/bash
set -eu
export PATH="$HOME/.local/bin:/opt/homebrew/bin:$PATH"
cd "$HOME/Desktop/Projects/cluster-workspace"
exec "$HOME/.local/bin/cove" offline
