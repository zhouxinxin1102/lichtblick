#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
set -euo pipefail
cd "$(dirname "$0")"
output="$PWD/reader.wasm"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
git init -q "$work"
git -C "$work" fetch -q --depth=1 https://github.com/zhouxinxin1102/foxglove-cyber_record-extension.git caa231e00d2674c4a4c5666d981cc018e2b33f21
git -C "$work" checkout -q FETCH_HEAD -- rust/src
cp reader.rs LICENSE NOTICE "$work/rust/src/"
cd "$work/rust/src"
# Normalize the scan path to section offsets, as used by the indexed path.
# Borrow payloads while dispatching instead of allocating every unsubscribed message.
sed -i 's/body_offset: section.payload_offset,/body_offset: offset,/;s/^fn decode_chunk_body/pub fn decode_chunk_body/' record.rs
rustc --edition 2024 --target wasm32-unknown-unknown --crate-type cdylib \
  -C opt-level=s -C panic=abort -C strip=symbols -C link-arg=--max-memory=536870912 \
  reader.rs -o "$output"
chmod 644 "$output"
