// SPDX-License-Identifier: MPL-2.0
// Open Sage 3.x for the browser: its fast code is written with AVX2 and FMA instructions. emscripten (4.0 and later, -mavx2 -msimd128
// -mrelaxed-simd) turns AVX2 into WebAssembly SIMD, two 4-lane halves at a time; what it lacks, or does one number at a time, stands here.
// Included before every source file (build3.sh, -include).
#pragma once
#ifndef TE_ROWS
#define TE_ROWS 4   // rows of the kernel at a time: as fast as 2 on a PC (16 registers), faster on a phone (32)
#endif
#include <immintrin.h>
#include <wasm_simd128.h>
#define __FMA__ 1
#define TE_I static inline __attribute__((__always_inline__))
TE_I v128_t te_madd(v128_t a, v128_t b, v128_t c) { return wasm_f32x4_relaxed_madd(a, b, c); }
TE_I __m256 _mm256_fmadd_ps(__m256 a, __m256 b, __m256 c) { __m256 r; r.v0 = (__m128)te_madd((v128_t)a.v0, (v128_t)b.v0, (v128_t)c.v0); r.v1 = (__m128)te_madd((v128_t)a.v1, (v128_t)b.v1, (v128_t)c.v1); return r; }
TE_I __m256 _mm256_fnmadd_ps(__m256 a, __m256 b, __m256 c) { return _mm256_sub_ps(c, _mm256_mul_ps(a, b)); }
TE_I __m128 _mm_fmadd_ps(__m128 a, __m128 b, __m128 c) { return (__m128)te_madd((v128_t)a, (v128_t)b, (v128_t)c); }
// emscripten's own take the unaligned type only.
TE_I __m256i _mm256_loadu_si256(const __m256i* p) { return _mm256_loadu_si256(reinterpret_cast<__m256i_u const*>(p)); }
TE_I void _mm256_storeu_si256(__m256i* p, __m256i a) { _mm256_storeu_si256(reinterpret_cast<__m256i_u*>(p), a); }
#define _mm_popcnt_u32(x) __builtin_popcount(x)
// Rounding to the nearest whole number (ties to even, as the desktop's): emscripten's does it one number at a time.
TE_I v128_t te_round(v128_t x) { return wasm_i32x4_relaxed_trunc_f32x4(wasm_f32x4_nearest(x)); }   // (never out of an int's range here)
TE_I __m256i te_cvtps256(__m256 x) { return _mm256_set_m128i((__m128i)te_round((v128_t)_mm256_extractf128_ps(x, 1)), (__m128i)te_round((v128_t)_mm256_castps256_ps128(x))); }
#define _mm256_cvtps_epi32(x) te_cvtps256(x)
#define _mm_cvtps_epi32(x) ((__m128i)te_round((v128_t)(x)))
// The whole-number kernel (dcfn_v6_routed.h, run_1panel_int8 and matvec_int8_1row, which te_patch.py turns to te_panels): 16 outputs a panel,
// four products a lane. The desktop engine has one instruction for it on 32 bytes; WebAssembly has relaxed_dot on 16, which a processor may carry
// out in two ways where its second number passes 127. te_dot_kind() looks which, once; every way gives the same whole numbers.
//   2: signed by signed (a phone's ARM chip): the inputs as they are            1: signed by unsigned (newer Intel and AMD): the inputs + 128, as the
//   desktop engine's AVX-VNNI      0: neither for certain: |input| by the weight with the input's sign, which is exact everywhere
#include <cstdint>
#include <cstddef>
inline int te_dot_kind() {
    static const int kind = [] {
        bool u = true, s = true; volatile int8_t wv[4] = {127, -127, 127, -127}; volatile int8_t xv[6] = {-1, -128, 127, 1, -56, 64};   // as unsigned: 255, 128, 127, 1, 200, 64
        for (int w1 : wv) for (int w2 : wv) for (int x1 : xv) for (int x2 : xv) {
            const v128_t w = wasm_i16x8_splat((int16_t)((w1 & 255) | ((w2 & 255) << 8))), x = wasm_i16x8_splat((int16_t)((x1 & 255) | ((x2 & 255) << 8)));
            const int r = wasm_i32x4_extract_lane(wasm_i32x4_relaxed_dot_i8x16_i7x16_add(w, x, wasm_i32x4_splat(5)), 0);
            u = u && r == 5 + 2 * (w1 * (x1 & 255) + w2 * (x2 & 255)); s = s && r == 5 + 2 * (w1 * x1 + w2 * x2);
        }
        return s ? 2 : u ? 1 : 0;
    }();
    return kind;
}
// A row of K inputs (a multiple of 8) as whole numbers + 128, the largest in size becoming 127: the desktop engine's quantize_row_u8_avx2, the same numbers.
static inline float te_quantize(const float* x, int K, uint8_t* out) {
    v128_t m = wasm_f32x4_splat(0), m2 = m;
    int k = 0;
    for (; k + 8 <= K; k += 8) { m = wasm_f32x4_pmax(m, wasm_f32x4_abs(wasm_v128_load(x + k))); m2 = wasm_f32x4_pmax(m2, wasm_f32x4_abs(wasm_v128_load(x + k + 4))); }
    m = wasm_f32x4_pmax(m, m2); m = wasm_f32x4_pmax(m, wasm_i32x4_shuffle(m, m, 2, 3, 0, 1)); m = wasm_f32x4_pmax(m, wasm_i32x4_shuffle(m, m, 1, 0, 3, 2));
    const float top = wasm_f32x4_extract_lane(m, 0);
    if (top <= 1e-12f) { __builtin_memset(out, 128, (size_t)K); return 0.0f; }
    const v128_t inv = wasm_f32x4_splat(127.0f / top), flip = wasm_i8x16_splat(-128);
    const auto four = [&](int at) { return te_round(wasm_f32x4_mul(wasm_v128_load(x + at), inv)); };
    for (k = 0; k + 16 <= K; k += 16)
        wasm_v128_store(out + k, wasm_v128_xor(wasm_i8x16_narrow_i16x8(wasm_i16x8_narrow_i32x4(four(k), four(k + 4)), wasm_i16x8_narrow_i32x4(four(k + 8), four(k + 12))), flip));
    if (k < K) { const v128_t q = wasm_i16x8_narrow_i32x4(four(k), four(k + 4)); wasm_v128_store64_lane(out + k, wasm_v128_xor(wasm_i8x16_narrow_i16x8(q, q), flip), 0); }
    return top * (1.0f / 127.0f);
}
template <bool Direct> struct TeQuad {                      // four inputs of one row, in every lane
    v128_t x, m;
    static inline __attribute__((__always_inline__)) TeQuad make(const void* p, v128_t flip) {
        TeQuad q; q.x = wasm_v128_xor(wasm_v128_load32_splat(p), flip);
        if constexpr (!Direct) { q.m = wasm_i8x16_shr(q.x, 7); q.x = wasm_i8x16_abs(q.x); }
        return q;
    }
    __attribute__((__always_inline__)) v128_t add(v128_t sum, v128_t w) const {
        if constexpr (!Direct) w = wasm_i8x16_sub(wasm_v128_xor(w, m), m);
        return wasm_i32x4_relaxed_dot_i8x16_i7x16_add(w, x, sum);
    }
};
// R rows by P panels beside one another. u: the inputs + 128, K4 groups of four, ldu apart; w: K4 * 64 bytes a panel.
template <int R, int P, bool Accum, bool Direct>
static inline void te_panels(const int8_t* w, int K4, const uint8_t* u, ptrdiff_t ldu, const int32_t* neg_col_sum128, const float* scale_w, const float* bias,
                             const float* row_scales, float* out, ptrdiff_t ldb) {
    const bool as_is = Direct && te_dot_kind() == 1;        // the inputs stay + 128, and the sums start at what takes the 128s back out
    const v128_t flip = as_is ? wasm_i8x16_splat(0) : wasm_i8x16_splat(-128);
    v128_t a[R][P * 4];
    for (int r = 0; r < R; ++r) for (int c = 0; c < P * 4; ++c) a[r][c] = as_is ? wasm_v128_load(neg_col_sum128 + 4 * c) : wasm_i32x4_splat(0);
    const ptrdiff_t stride = (ptrdiff_t)K4 * 64;
    for (int k = 0; k < K4; ++k) {
        TeQuad<Direct> q[R];
        for (int r = 0; r < R; ++r) q[r] = TeQuad<Direct>::make(u + r * ldu + 4 * k, flip);
        for (int p = 0; p < P; ++p) for (int c = 0; c < 4; ++c) {
            const v128_t v = wasm_v128_load(w + p * stride + k * 64 + 16 * c);
            for (int r = 0; r < R; ++r) a[r][4 * p + c] = q[r].add(a[r][4 * p + c], v);
        }
    }
    for (int r = 0; r < R; ++r) {
        const v128_t sx = wasm_v128_load32_splat(row_scales + r); float* d = out + r * ldb;
        for (int c = 0; c < P * 4; ++c) {
            v128_t f = te_madd(wasm_f32x4_convert_i32x4(a[r][c]), wasm_f32x4_mul(sx, wasm_v128_load(scale_w + 4 * c)), wasm_v128_load(bias + 4 * c));
            if constexpr (Accum) f = wasm_f32x4_add(f, wasm_v128_load(d + 4 * c));
            wasm_v128_store(d + 4 * c, f);
        }
    }
}
template <int MR, bool Accum, bool Direct, typename Net>
TE_I void te_run_panel(const Net& L, int p, const uint8_t* u, int ldu, const float* row_scales, float* out, int ldb) {
    const int m0 = p * 16; const int8_t* w = L.W_vnni.ptr + (size_t)p * (size_t)L.K4 * 64u;
    constexpr int ROWS = TE_ROWS;
    for (int r = 0; r < MR;) {
        const auto go = [&]<int R>() { te_panels<R, 1, Accum, Direct>(w, L.K4, u + (ptrdiff_t)r * ldu, ldu, L.neg_col_sum128.ptr + m0, L.scale_w.ptr + m0, L.bias.ptr + m0, row_scales + r, out + (ptrdiff_t)r * ldb + m0, ldb); r += R; };
        if (MR - r >= ROWS) go.template operator()<ROWS>(); else if (MR - r >= 2) go.template operator()<2>(); else go.template operator()<1>();
    }
}
template <bool Accum, bool Direct, typename Net>
TE_I void te_run_row(const Net& L, const uint8_t* u, float sx, float* out) {
    for (int p = 0; p < L.npan;) {
        const int m0 = p * 16; const int8_t* w = L.W_vnni.ptr + (size_t)p * (size_t)L.K4 * 64u;
        if (L.npan - p >= 2) { te_panels<1, 2, Accum, Direct>(w, L.K4, u, 0, L.neg_col_sum128.ptr + m0, L.scale_w.ptr + m0, L.bias.ptr + m0, &sx, out + m0, 0); p += 2; }
        else { te_panels<1, 1, Accum, Direct>(w, L.K4, u, 0, L.neg_col_sum128.ptr + m0, L.scale_w.ptr + m0, L.bias.ptr + m0, &sx, out + m0, 0); p += 1; }
    }
}
