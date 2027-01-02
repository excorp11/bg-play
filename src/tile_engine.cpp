// SPDX-License-Identifier: MPL-2.0
// The tiles' API (te_*) on Open Sage 3.x's own engine (DirectCubefulEngine, one network). One engine per WebAssembly instance / web worker.
// The answers have the form of the 2.1 build's tile_engine.cpp, so the pages need no change for it. No setting of a search or a rollout is copied
// here: the plies and the truncated rollouts 1T, 2T and 3T are the engine's own, as the Python package calls them (bgsage/direct_cubeful.py).
#include <algorithm>
#include <array>
#include <atomic>
#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <functional>
#include <iomanip>
#include <limits>
#include <locale>
#include <memory>
#include <mutex>
#include <optional>
#include <random>
#include <sstream>
#include <stdexcept>
#include <string>
#include <thread>
#include <vector>
#include <condition_variable>
#include <map>
#include <unordered_map>
#include <chrono>
#include <iostream>
#define private public   // one play's value at N-ply needs the engine's "specialist_root", which only a private function takes
#include "bgbot/direct_cubeful.h"
#undef private
#ifdef __EMSCRIPTEN__
#include <emscripten.h>
EM_JS(void, te_js_progress, (int done, int total), {
  if (typeof self !== 'undefined' && self.__teProgress) self.__teProgress(done, total);
});
#else
static void te_js_progress(int, int) {}
#endif
using namespace bgbot;
static std::unique_ptr<DirectCubefulEngine> g;
static std::string last_error;
static char* dup_str(const std::string& t) { char* o = (char*)std::malloc(t.size() + 1); std::memcpy(o, t.c_str(), t.size() + 1); return o; }
// owner: 0 centred, 1 the side on roll owns, 2 the opponent owns. away1/away2 = 0 for money.
static CubeInfo make_ci(int cv, int co, int jac, int bea, int a1, int a2, int cr) {
    const bool money = a1 == 0;
    return CubeInfo{cv, static_cast<CubeOwner>(co), {a1, a2, cr != 0}, -1.0f, money && jac != 0, money && bea != 0};
}
static Board to_board(const int* b26) { Board b{}; std::copy(b26, b26 + 26, b.begin()); return b; }
template <typename T> static void arr(std::ostringstream& s, const T& a) { s << '['; for (size_t i = 0; i < a.size(); ++i) { if (i) s << ','; s << a[i]; } s << ']'; }
static std::ostringstream out(int digits) { std::ostringstream s; s.imbue(std::locale::classic()); s << std::setprecision(digits) << std::boolalpha; return s; }
static void need(bool ok, const char* what) { if (!ok) throw std::invalid_argument(what); }
template <typename F> static char* answer(F f) {
    try { need(bool(g), "engine unavailable"); return dup_str(f()); }
    catch (const std::exception& ex) { last_error = ex.what(); return nullptr; }
    catch (...) { last_error = "evaluation failed"; return nullptr; }
}
static std::array<float, 5> probs_of(const DirectCubeDecision& cd) { return cd.has_cubeless ? cd.probs : std::array<float, 5>{}; }
// The value of a play from the decision of the side to roll after it (bgsage: evaluate_checker_nply's apply_cd_to_move).
static std::array<float, 5> mover_probs(const DirectCubeDecision& cd) { return dcfn_detail::flip_cubeless_probs(probs_of(cd)); }
static DirectCubefulEngine::RolloutHooks* hooks_for(DirectCubefulEngine::RolloutHooks& h) { h.progress = [](int d, int t) { te_js_progress(d, t); }; return &h; }
// preset 1, 2, 3: the engine's own 1T, 2T, 3T. 4: the author's full rollout (scripts/benchmark_money.py): to the end, 3-ply plays and cube decisions.
static int level_of(int preset) { need(preset >= 1 && preset <= 4, "unknown rollout preset"); return preset == 4 ? 0 : preset; }

extern "C" {
int te_create(const char* type, const char* paths, const char*, const char*) {
    try {
        need(std::string(type) == "direct_cubeful", "unsupported model strategy");
        std::string p(paths); while (!p.empty() && p.back() == '\n') p.pop_back();
        need(!p.empty() && p.find('\n') == std::string::npos, "one network is expected");
        g = std::make_unique<DirectCubefulEngine>(p); g->set_bifurcation_policy(1, 0.005f);      // as the Python package sets it
        last_error.clear(); return 1;
    } catch (const std::exception& ex) { last_error = ex.what(); return 0; }
    catch (...) { last_error = "engine initialization failed"; return 0; }
}
const char* te_error() { return last_error.c_str(); }
int te_dot_kind_of() { return te_dot_kind(); }
void te_free(char* p) { std::free(p); }
void te_reset_cache() { if (g) g->clear_search_cache(); }
// Legal plays only (distinct resulting boards), no evaluation.
char* te_legal(const int* b26, int d1, int d2) {
    return answer([&] { std::vector<Board> c; possible_boards(to_board(b26), d1, d2, c);
        auto s = out(6); s << '['; for (size_t i = 0; i < c.size(); ++i) { if (i) s << ','; arr(s, c[i]); } s << ']'; return s.str(); });
}
// All legal plays scored at 1-ply cubeful (mover's view, post-move probs), best first.
char* te_moves(const int* b26, int d1, int d2, int cv, int co, int jac, int bea, int a1, int a2, int cr) {
    return answer([&] { const auto v = g->analyze_checker_1ply(to_board(b26), d1, d2, make_ci(cv, co, jac, bea, a1, a2, cr), true);
        auto s = out(7); s << '['; for (size_t i = 0; i < v.size(); ++i) { if (i) s << ','; s << "{\"b\":"; arr(s, v[i].board); s << ",\"e\":" << v[i].equity << ",\"p\":"; arr(s, v[i].probs); s << '}'; }
        s << ']'; return s.str(); });
}
// One post-move position at N-ply (2 to 4), as the engine values that play in its own ranking.
char* te_eval(const int* b26, const int* cand26, int ply, int cv, int co, int jac, int bea, int a1, int a2, int cr) {
    return answer([&] { need(ply >= 1 && ply <= 4, "1 to 4 plies");
        const Board board = to_board(b26), opp = flip(to_board(cand26)); const CubeInfo ci = flip_cube_perspective(make_ci(cv, co, jac, bea, a1, a2, cr)); DirectCubeDecision cd;
        if (ply == 1 || dcfn_detail::exact_board_award(opp)) cd = g->evaluate_cube_1ply(opp, ci, true);
        else g->evaluate_cube_nply_multi_roots(&opp, 1, ci, ply, true, 1, &cd, nullptr, ply >= 3 && hnfl_detail::classify_contact_regime20(board) >= 13);
        auto s = out(8); s << "{\"e\":" << -cd.optimal_equity << ",\"p\":"; arr(s, mover_probs(cd)); s << '}'; return s.str(); });
}
// Cube decision for the side on roll at N-ply (1 to 4).
char* te_cube(const int* b26, int ply, int cv, int co, int jac, int bea, int a1, int a2, int cr) {
    return answer([&] { need(ply >= 1 && ply <= 4, "1 to 4 plies");
        const Board b = to_board(b26); const CubeInfo ci = make_ci(cv, co, jac, bea, a1, a2, cr);
        const auto cd = ply == 1 ? g->evaluate_cube_1ply(b, ci, true) : g->analyze_cube_nply(b, ci, ply, true, 1);
        const char* action = !cd.should_double ? "No Double" : cd.is_beaver ? "Double/Beaver" : cd.should_take ? "Double/Take" : "Double/Pass";
        auto s = out(9); s << "{\"probs\":"; arr(s, probs_of(cd));
        s << ",\"cubeless_equity\":" << cd.cubeless_equity << ",\"equity_nd\":" << cd.equity_nd << ",\"equity_dt\":" << cd.equity_dt << ",\"equity_dp\":" << cd.equity_dp
          << ",\"should_double\":" << cd.should_double << ",\"should_take\":" << cd.should_take << ",\"optimal_equity\":" << cd.optimal_equity << ",\"optimal_action\":\"" << action
          << "\",\"is_beaver\":" << cd.is_beaver << ",\"eval_level\":\"" << ply << "-ply\",\"cubeless_se\":null,\"equity_nd_se\":null,\"equity_dt_se\":null}";
        return s.str(); });
}
char* te_rollout_play(const int* post26, int preset, int n, int seed, int cv, int co, int jac, int bea, int a1, int a2, int cr) {
    return answer([&] { const int L = level_of(preset); const Board opp = flip(to_board(post26)); const CubeInfo ci = flip_cube_perspective(make_ci(cv, co, jac, bea, a1, a2, cr));
        DirectCubefulEngine::RolloutHooks h;
        const auto cd = L ? g->evaluate_cube_rollout(opp, ci, L, n, (unsigned)seed, 1, -1, -1, -1, -1, -1, -1, -1, hooks_for(h))
                          : g->evaluate_cube_rollout(opp, ci, 0, n, (unsigned)seed, 1, 0, 3, 3, 20, 3, 3, -1, hooks_for(h));
        auto s = out(8); s << "{\"e\":" << -cd.optimal_equity << ",\"se\":" << (!cd.should_double ? cd.equity_nd_se : cd.should_take ? cd.equity_dt_se : 0.0f) << ",\"p\":"; arr(s, mover_probs(cd)); s << '}';
        return s.str(); });
}
char* te_rollout_cube(const int* b26, int preset, int n, int seed, int cv, int co, int jac, int bea, int a1, int a2, int cr) {
    return answer([&] { const int L = level_of(preset); const Board b = to_board(b26); const CubeInfo ci = make_ci(cv, co, jac, bea, a1, a2, cr);
        DirectCubefulEngine::RolloutHooks h;
        const auto cd = L ? g->analyze_cube_rollout(b, ci, L, n, (unsigned)seed, 1, -1, -1, -1, -1, -1, -1, -1, hooks_for(h))
                          : g->analyze_cube_rollout(b, ci, 0, n, (unsigned)seed, 1, 0, 3, 3, 20, 3, 3, -1, hooks_for(h));
        auto s = out(8); s << "{\"nd\":" << cd.equity_nd << ",\"nd_se\":" << cd.equity_nd_se << ",\"dt\":" << cd.equity_dt << ",\"dt_se\":" << cd.equity_dt_se << ",\"gap_se\":" << cd.equity_double_gap_se << ",\"p\":";
        arr(s, probs_of(cd)); s << '}'; return s.str(); });
}
}
