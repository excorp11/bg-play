#!/usr/bin/env python3
# Open Sage 3.x's headers for the browser build: a smaller table of known values (direct_cubeful.h); the whole-number kernel (dcfn_v6_routed.h) goes to wasm_avx2.h's te_panels, its inputs' rounding to te_quantize, and the switch that
# asks for the desktop's AVX-VNNI asks te_dot_kind() in its place. It stops when a text is not there exactly once: look at a newer release before building it.
# usage: te_patch.py <bgsage>/cpp/include <out include dir>
import shutil, sys
src, out = sys.argv[1:]
shutil.copytree(src, out, dirs_exist_ok=True); p = out + '/bgbot/dcfn_v6_routed.h'; s = open(p).read()
def change(old, new, note):
    global s
    if s.count(old) != 1: sys.exit(f'te_patch.py: {note}: found {s.count(old)} times, expected once. This release needs a look.')
    s = s.replace(old, new)
change("""        const int8_t* pan_base = L.W_vnni.ptr + static_cast<size_t>(p) * static_cast<size_t>(L.K4) * 64u;
        const int m0 = p * PW;
#if defined(BGBOT_DCFN_AVX2)
""", """        te_run_panel<MR, Accum, UseVnni>(L, p, U_q, ldu, row_scales, B_out, ldb);   // the tiles: wasm_avx2.h
#if 0
        const int8_t* pan_base = nullptr; const int m0 = 0;
""", 'run_1panel_int8')
a = s.index('te_run_panel<MR'); b = s.index('#else', a); c = s.index('#endif', b); s = s[:b] + s[c:]                 # its plain version goes too
change("""        const float sx = quantize_row_u8_scalar(x, L.K, u_tmp);
#if defined(BGBOT_DCFN_AVX2)
        const int32_t* u4_ptr""", """        const float sx = quantize_row_u8_scalar(x, L.K, u_tmp);
        te_run_row<Accum, UseVnni>(L, u_tmp, sx, y);   // the tiles: wasm_avx2.h
#if 0
        const int32_t* u4_ptr""", 'matvec_int8_1row')
a = s.index('te_run_row<Accum'); b = s.index('#else', a); c = s.index('#endif', b); s = s[:b] + s[c:]
change("""        use_vnni = has_avx_vnni_runtime();""", """        use_vnni = te_dot_kind() != 0;""", 'use_vnni')
change('    return quantize_row_u8_avx2(x, K, u_out);', '    return te_quantize(x, K, u_out);   // the tiles: wasm_avx2.h', 'quantize_row_u8_scalar')
open(p, 'w').write(s)
p = out + '/bgbot/direct_cubeful.h'; s = open(p).read()
# the table of values already worked out: 50 MB for a desktop's many threads; 6 MB is faster in a browser (one thread, a small cache) and gives the same figures
change('SHARED_TT_SIZE = (1u << 18);', 'SHARED_TT_SIZE = (1u << 15);   // the tiles', 'SHARED_TT_SIZE')
open(p, 'w').write(s)
