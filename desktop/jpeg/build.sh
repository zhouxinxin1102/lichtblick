#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
# Build the minimal LGPL FFmpeg CLI pair on the target architecture.
set -euo pipefail
cd "$(dirname "$0")"
target="${1:?Expected platform-architecture}"
case "$target" in
  linux-x64|linux-arm64|darwin-x64|darwin-arm64|win32-x64|win32-arm64) ;;
  *) echo "Unsupported JPEG decoder target: $target" >&2; exit 1 ;;
esac
out="$PWD/dist/$target"
src="$(mktemp -d)"
trap 'rm -rf "$src"' EXIT
mkdir -p "$out"
url=https://deb.debian.org/debian/pool/main/f/ffmpeg/ffmpeg_7.1.5.orig.tar.xz
curl --fail --location --retry 3 "$url" -o "$src/source.tar.xz"
hash="de668509caf9e35e3cd162473441fdb29538c6d96ed080292b3cf9e6fc5d558f"
if [[ "$target" == darwin-* ]]; then
  actual="$(shasum -a 256 "$src/source.tar.xz" | awk '{print $1}')"
else
  actual="$(sha256sum "$src/source.tar.xz" | awk '{print $1}')"
fi
[[ "$actual" == "$hash" ]] || { echo "FFmpeg source SHA-256 mismatch" >&2; exit 1; }
tar -xf "$src/source.tar.xz" -C "$src" --strip-components=1
extra=()
ext=""
if [[ "$target" == win32-* ]]; then
  ext=".exe"
  extra=(--extra-ldflags=-static)
fi
if [[ "$target" == win32-arm64 ]]; then
  # The MSYS shell is x64 even on ARM Windows; explicitly select native ARM LLVM.
  extra+=(--arch=aarch64 --target-os=mingw32 --cc=clang --cxx=clang++ \
    --ar=llvm-ar --nm=llvm-nm --ranlib=llvm-ranlib --strip=llvm-strip)
fi
(
  cd "$src"
  ./configure --disable-everything --disable-autodetect --disable-network --disable-doc \
    --disable-debug --disable-avdevice --disable-swresample --disable-x86asm \
    --enable-ffmpeg --enable-ffprobe --enable-decoder=h264,hevc,mjpeg,rawvideo \
    --enable-encoder=mjpeg,rawvideo --enable-parser=h264,hevc,mjpeg \
    --enable-demuxer=h264,hevc,mjpeg,rawvideo --enable-muxer=mpjpeg,rawvideo \
    --enable-protocol=pipe,file --enable-filter=showinfo,format,scale,null \
    --enable-small --enable-pic --enable-static --disable-shared "${extra[@]}" || { tail -100 ffbuild/config.log >&2; exit 1; }
  make -j"${JOBS:-4}" "ffmpeg$ext" "ffprobe$ext"
)
cp "$src/ffmpeg$ext" "$src/ffprobe$ext" "$out/"
cp "$src/COPYING.LGPLv2.1" "$src/LICENSE.md" "$src/config.h" "$src/ffbuild/config.mak" "$out/"
cp "$src/source.tar.xz" "$out/ffmpeg-7.1.5.tar.xz"
cp ./build.sh "$out/"
chmod 755 "$out/ffmpeg$ext" "$out/ffprobe$ext"
"$out/ffmpeg$ext" -version
"$out/ffprobe$ext" -version
