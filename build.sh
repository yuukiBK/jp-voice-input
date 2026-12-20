#!/bin/bash
# 録音ヘルパー（Intel / Apple Silicon 両対応）をビルドして vsix を作る
set -euo pipefail
cd "$(dirname "$0")"
swiftc -O -target arm64-apple-macos11 helper/main.swift -o /tmp/voicehelper_arm64
swiftc -O -target x86_64-apple-macos11 helper/main.swift -o /tmp/voicehelper_x86_64
lipo -create /tmp/voicehelper_arm64 /tmp/voicehelper_x86_64 -output helper/voicehelper
# 途中表示（macOS 26 の内蔵音声認識）は古い macOS で録音側を巻き込まないよう別のプログラムにする
swiftc -parse-as-library -O -target arm64-apple-macos26.0 helper/live.swift -o /tmp/livehelper_arm64
swiftc -parse-as-library -O -target x86_64-apple-macos26.0 helper/live.swift -o /tmp/livehelper_x86_64
lipo -create /tmp/livehelper_arm64 /tmp/livehelper_x86_64 -output helper/livehelper
rm -f ./*.vsix
npx --yes @vscode/vsce package
