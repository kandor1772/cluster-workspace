#!/bin/bash
set -eu
umask 077
export PATH=/usr/bin:/bin:/opt/homebrew/bin
unset NODE_OPTIONS NODE_PATH
cd "$HOME"
resources="$HOME/Applications/Cluster Messages.app/Contents/Resources"
exec /opt/homebrew/bin/node "$resources/terminal/chat.mjs" "$@"
