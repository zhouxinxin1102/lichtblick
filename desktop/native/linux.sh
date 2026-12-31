#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
set -euo pipefail
cd "$(dirname "$0")/../.."
export TS_NODE_COMPILER_OPTIONS='{"module":"commonjs","rootDir":"."}'
export TS_NODE_TRANSPILE_ONLY=1
export NODE_OPTIONS="${NODE_OPTIONS:-} --max-old-space-size=5900"
./ci/yarn-cloud.sh install --immutable --mode=skip-build
./ci/yarn-cloud.sh desktop:prepare:native
./ci/yarn-cloud.sh tsc --noEmit -p packages/suite-desktop
for target in 0 1 2 3; do
  NATIVE_BUILD_TARGET=$target ./ci/yarn-cloud.sh webpack --mode production --config desktop/native/webpack.cjs
done
./ci/yarn-cloud.sh package --linux dir "$@"
