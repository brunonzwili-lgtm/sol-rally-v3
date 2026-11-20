#!/bin/bash
# Install Emscripten where build.sh and build_deps.sh expect it: ~/emsdk.
set -e

EMSDK_DIR="$HOME/emsdk"

if [ ! -d "$EMSDK_DIR" ]; then
    git clone https://github.com/emscripten-core/emsdk.git --depth=1 "$EMSDK_DIR"
fi
cd "$EMSDK_DIR"
./emsdk update
./emsdk install latest
./emsdk activate latest
