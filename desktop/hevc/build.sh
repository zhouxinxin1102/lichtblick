#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
set -euo pipefail
cd "$(dirname "$0")"
case "$(uname -sm)" in
  'Linux x86_64') arch=x64 ;;
  'Linux aarch64') arch=arm64 ;;
  *) echo 'Build on the target Linux architecture' >&2; exit 1 ;;
esac
asm=()
if [[ "$arch" == x64 ]] && { [[ "${HEVC_PORTABLE:-0}" == 1 ]] || ! command -v nasm >/dev/null; }; then
  echo "Building portable HEVC decoder without x86 assembly" >&2
  asm=(--disable-x86asm)
fi
hw=()
if [[ "${HEVC_NVDEC:-0}" == 1 ]]; then
  hw+=(--enable-ffnvcodec --enable-cuda --enable-nvdec --enable-hwaccel=hevc_nvdec)
fi
if [[ "${HEVC_VAAPI:-0}" == 1 ]]; then
  pkg-config --exists libva-drm
  hw+=(--enable-vaapi --enable-hwaccel=hevc_vaapi)
fi
out="$PWD/dist/linux-$arch"
src="$(mktemp -d)"
trap 'rm -rf "$src"' EXIT
mkdir -p "$out"
url=https://deb.debian.org/debian/pool/main/f/ffmpeg/ffmpeg_7.1.5.orig.tar.xz
curl --fail --location --retry 3 "$url" -o "$src/source.tar.xz"
echo "de668509caf9e35e3cd162473441fdb29538c6d96ed080292b3cf9e6fc5d558f  $src/source.tar.xz" | sha256sum -c
tar -xf "$src/source.tar.xz" -C "$src" --strip-components=1
(
 cd "$src"
 ./configure --disable-everything --disable-autodetect --disable-network --disable-programs --disable-doc --disable-avformat --disable-avfilter --disable-avdevice --disable-swresample "${asm[@]}" "${hw[@]}" --enable-decoder=hevc --enable-small --enable-pic --enable-shared --disable-static --prefix="$src/install"
 if [[ "${HEVC_NVDEC:-0}" == 1 ]]; then grep -qx '#define CONFIG_HEVC_NVDEC_HWACCEL 1' config_components.h; fi
 if [[ "${HEVC_VAAPI:-0}" == 1 ]]; then grep -qx '#define CONFIG_HEVC_VAAPI_HWACCEL 1' config_components.h; fi
 make -j"${JOBS:-2}"
 make install
)
./bundle.sh "$src" "$out"
