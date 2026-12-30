#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
set -euo pipefail
src="$1"
out="$2"
mkdir -p "$out"
cc -O2 -Wall -Wextra -I"$src/install/include" "$(dirname "$0")/decoder.c" -L"$src/install/lib" -Wl,-rpath,'$ORIGIN',--disable-new-dtags -lavcodec -lswscale -lavutil -o "$out/decoder"
cp -L "$src/install/lib/libavcodec.so.61" "$src/install/lib/libavutil.so.59" "$src/install/lib/libswscale.so.8" "$out/"
cp "$src/COPYING.LGPLv2.1" "$src/LICENSE.md" "$src/config.h" "$out/"
cp "$src/source.tar.xz" "$out/ffmpeg-7.1.5.tar.xz"
cp "$(dirname "$0")"/{build.sh,bundle.sh,decoder.c} "$out/"
chmod 755 "$out/decoder" "$out"/lib*.so.*
chmod 644 "$out"/{ffmpeg-7.1.5.tar.xz,LICENSE.md,COPYING.LGPLv2.1,config.h,decoder.c}
