#!/bin/bash
# Build the tiles' Open Sage engine (engine.js + engine.wasm) from a bgsage 3.x source tree (run in a Claude workspace).
# Current build (2027-01-02): bgsage v3.4.20261222 (tag; https://github.com/markbgsage/bgsage), ENGINE_V 3.4.20261222.1.
# The tools, all reachable from a workspace (the emsdk's own download is blocked):
#   micromamba from github.com/mamba-org/micromamba-releases (releases/latest/download/micromamba-linux-64), then
#     MAMBA_ROOT_PREFIX=$PWD/mm ./micromamba create -y -n em -c conda-forge emscripten=4.0.9      (emscripten 4.0.9, clang 21)
#   its optimiser does not fit it: github.com/WebAssembly/binaryen release version_123, unpacked; EM_BINARYEN_ROOT names its folder
#   export PATH=$PWD/mm/envs/em/bin:$PATH EM_CACHE=$PWD/emcache EM_BINARYEN_ROOT=$PWD/binaryen-version_123
#   git init s && cd s && git remote add origin https://github.com/markbgsage/bgsage &&
#     git fetch --depth 1 --filter=blob:limit=1m origin refs/tags/v3.4.20261222 && git checkout FETCH_HEAD
#   ./build.sh s out                     # out/engine.js + out/engine.wasm (a pair: always publish both)
# 3.x is written for desktop processors (AVX2). wasm_avx2.h gives the browser what it needs for that; te_patch.py makes the two changes to Open
# Sage's own headers (MPL-2.0). tile_engine.cpp is the tiles' API (te_*). Against the Python package: about 1e-6 at every ply, rollouts 1e-8.
# -ffp-contract=off is needed: with -mrelaxed-simd, clang 21's own merging of a multiply and an add gives wrong figures (found 1 January 2027).
# The engine needs a browser with relaxed SIMD: Chrome 114 or later (Android, Windows); Safari and Firefox by version.
# The network (weights-bundle.wasm + manifest.json) is bgsage's sl_s13_cubeful.dcfn as it is; 3.x reads no bear-off database.
# The build of 2.1 (until January 2027: wasm_sigmoid.py, rollout_luck.py, emscripten 3.1.6) is in git, commit 3f7cc1c.
# usage: build.sh <bgsage checkout> <out dir> [extra em++ flags]
set -e
HERE=$(cd "$(dirname "$0")" && pwd); SRC=$(cd "$1" && pwd); OUT=$2; shift 2; mkdir -p "$OUT/obj"; OUT=$(cd "$OUT" && pwd)
R=$SRC/cpp; python3 "$HERE/te_patch.py" "$R/include" "$OUT/include"; F="-std=c++20 -O3 -funsafe-math-optimizations -fno-math-errno -ffp-contract=off -msimd128 -mrelaxed-simd -mavx2 -include $HERE/wasm_avx2.h -Wno-everything -DNOMINMAX -I$OUT/include -I$R/src $*"
for s in board moves strategy pubeval game encoding training multipy cube cube_eval match_equity bearoff cuda_nn_stub neural_net rollout; do echo "$R/src/$s.cpp $OUT/obj/$s.o"; done > "$OUT/list"
echo "$HERE/tile_engine.cpp $OUT/obj/te.o" >> "$OUT/list"
xargs -P 2 -L 1 bash -c 'em++ '"$F"' -c "$0" -o "$1"' < "$OUT/list"
em++ -O3 -msimd128 -mrelaxed-simd "$OUT"/obj/*.o -o "$OUT/engine.js" -sMODULARIZE=1 -sEXPORT_NAME=createEngine -sENVIRONMENT=web,worker,node \
  -sFORCE_FILESYSTEM=1 -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=67108864 -sSTACK_SIZE=16777216 \
  -sEXPORTED_FUNCTIONS=_te_create,_te_moves,_te_eval,_te_cube,_te_legal,_te_rollout_play,_te_rollout_cube,_te_free,_te_error,_te_reset_cache,_te_dot_kind_of,_malloc,_free \
  -sEXPORTED_RUNTIME_METHODS=FS,UTF8ToString,stringToUTF8,lengthBytesUTF8,HEAP32
ls -l "$OUT/engine.js" "$OUT/engine.wasm" | awk '{print $5, $9}'
