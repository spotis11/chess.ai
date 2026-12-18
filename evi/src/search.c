#include "search.h"
#include "eval.h"
#include "movegen.h"
#include "nnue.h"
#include "util.h"

static int mat_value_of(int piece);

typedef struct {
  uint64_t key;
  Move move;
  int32_t score;
  int8_t depth;
  uint8_t flag;
  uint8_t age;
  uint8_t pad[2];
} TTEntry;

enum { TT_NONE = 0, TT_EXACT = 1, TT_LOWER = 2, TT_UPPER = 3 };

static TTEntry *g_tt = 0;
static uint32_t g_tt_count = 0;
static uint8_t g_age = 0;

SearchInfo g_search;

static Move g_killers[2][MAX_PLY];
static int g_history[2][64][64];
static Move g_counter[2][64][64];  /* [side][prev from][prev to] -> best reply */
static Move g_move_stack[MAX_PLY + 8];
static Move g_pv_table[MAX_PLY][MAX_PLY];
static int g_pv_len[MAX_PLY];

static int g_max_depth = 128;
static int g_stop_on_nodes = 0;
static int g_show_wdl = 0;
static int g_limit_strength = 0;
static int g_uci_elo = 3500;
static int g_skill = 20;

static uint64_t g_rng_state = 0x2545F4914F6CDD1Dull;
static uint64_t rng_next(void) {
  g_rng_state ^= g_rng_state >> 12; g_rng_state ^= g_rng_state << 25; g_rng_state ^= g_rng_state >> 27;
  return g_rng_state * 2685821657736338717ull;
}

void search_set_options(int limit_strength, int uci_elo, int skill, int show_wdl) {
  g_limit_strength = limit_strength;
  g_uci_elo = clamp_i(uci_elo, 600, 3500);
  g_skill = clamp_i(skill, 0, 20);
  g_show_wdl = show_wdl;
}
int search_get_skill(void) { return g_skill; }

void search_init(void) {
  evi_memset(g_killers, 0, sizeof g_killers);
  evi_memset(g_history, 0, sizeof g_history);
#ifdef EVI_WASM
  search_set_hash(16);
#else
  search_set_hash(64);
#endif
}

void search_set_hash(int mb) {
  if (mb < 1) mb = 1;
  if (mb > 4096) mb = 4096;
  uint32_t count = (uint32_t)((uint64_t)mb * 1024 * 1024 / sizeof(TTEntry));
  uint32_t pow2 = 1;
  while (pow2 * 2 <= count) pow2 *= 2;
  if (g_tt) free(g_tt);
  g_tt = (TTEntry *)malloc((size_t)pow2 * sizeof(TTEntry));
  if (!g_tt) { pow2 = 0; }
  g_tt_count = pow2 ? pow2 : 0;
  if (g_tt) evi_memset(g_tt, 0, (size_t)g_tt_count * sizeof(TTEntry));
}

void search_clear(void) {
  if (g_tt) evi_memset(g_tt, 0, (size_t)g_tt_count * sizeof(TTEntry));
  evi_memset(g_killers, 0, sizeof g_killers);
  evi_memset(g_history, 0, sizeof g_history);
  evi_memset(g_counter, 0, sizeof g_counter);
  g_age++;
}

static inline uint32_t tt_index(uint64_t key) { return (uint32_t)key & (g_tt_count - 1); }

static int tt_probe(Position *p, int depth, int alpha, int beta, int ply, Move *out) {
  if (!g_tt_count) return 0;
  TTEntry *e = &g_tt[tt_index(p->key)];
  if (e->key != p->key || e->flag == TT_NONE) return 0;
  *out = e->move;
  if (e->depth < depth) return 0;
  int s = e->score;
  if (s > MATE_IN_MAX) s -= ply;
  else if (s < -MATE_IN_MAX) s += ply;
  if (e->flag == TT_EXACT) return s;
  if (e->flag == TT_LOWER && s >= beta) return s;
  if (e->flag == TT_UPPER && s <= alpha) return s;
  return 0;
}

static void tt_store(Position *p, int depth, int score, int flag, Move m, int ply) {
  if (!g_tt_count) return;
  TTEntry *e = &g_tt[tt_index(p->key)];
  if (e->key == p->key && e->depth > depth && e->age == g_age) return;
  if (score > MATE_IN_MAX) score += ply;
  else if (score < -MATE_IN_MAX) score -= ply;
  e->key = p->key;
  e->move = m;
  e->score = score;
  e->depth = (int8_t)depth;
  e->flag = (uint8_t)flag;
  e->age = g_age;
}

static void update_pv(int ply, Move m) {
  g_pv_table[ply][0] = m;
  for (int i = 0; i < g_pv_len[ply + 1]; i++) g_pv_table[ply][i + 1] = g_pv_table[ply + 1][i];
  g_pv_len[ply] = g_pv_len[ply + 1] + 1;
}

static void make_null(Position *p, int *old_ep, uint64_t *old_key, int *old_hm) {
  *old_ep = p->ep;
  *old_key = p->key;
  *old_hm = p->halfmove;
  if (p->ep >= 0) p->key ^= g_zobrist_ep[FILE_OF(p->ep)];
  p->ep = -1;
  p->halfmove++;
  p->key ^= g_zobrist_side;
  p->side ^= 1;
}
static void unmake_null(Position *p, int old_ep, uint64_t old_key, int old_hm) {
  p->side ^= 1;
  p->ep = (int8_t)old_ep;
  p->key = old_key;
  p->halfmove = old_hm;
}

static int is_draw(const Position *p, uint64_t *keys, int ply) {
  if (p->halfmove >= 100) return 1;
  if (insufficient_material(p)) return 1;
  for (int i = ply - 2; i >= 0; i -= 2) {
    if (keys[i] == p->key) return 1;
  }
  return 0;
}

static int qsearch(Position *p, int alpha, int beta, int ply, uint64_t *keys) {
  g_search.nodes++;
  if ((g_search.nodes & 1023) == 0) {
    if (evi_stop_flag) { g_search.stopped = 1; return 0; }
    if (g_search.hard_ms && evi_now_ms() - g_search.start_ms >= g_search.hard_ms) { g_search.stopped = 1; return 0; }
    if (g_stop_on_nodes && (int)g_search.nodes >= g_stop_on_nodes) { g_search.stopped = 1; return 0; }
  }
  if (ply >= MAX_PLY - 2) return evaluate(p);
  if (ply > g_search.seldepth) g_search.seldepth = ply;
  if (is_draw(p, keys, ply)) return 0;
  int in_chk = in_check(p);
  int stand = -INF;
  if (!in_chk) {
    stand = evaluate(p);
    if (stand >= beta) return stand;
    if (stand > alpha) alpha = stand;
  }
  Move ttmove = MOVE_NONE;
  int tts = tt_probe(p, 0, alpha, beta, ply, &ttmove);
  if (tts && !in_chk) return tts;

  MoveList ml;
  if (in_chk) gen_moves(p, &ml); else gen_tactical(p, &ml);
  int best = in_chk ? -INF : stand;
  Move bestm = MOVE_NONE;

  int scores[MAX_MOVES];
  for (int i = 0; i < ml.count; i++) {
    Move m = ml.moves[i];
    int captured = p->board[TO(m)];
    if (IS_EP(m)) captured = MAKE_PIECE(p->side ^ 1, PAWN);
    int sc = captured ? 100000 + 10 * mat_value_of(captured) - mat_value_of(p->board[FROM(m)]) : 0;
    if (IS_PROMO(m)) sc += 90000;
    if (m == ttmove) sc += 500000;
    scores[i] = sc;
  }
  for (int i = 0; i < ml.count; i++) {
    int bi = i;
    for (int j = i + 1; j < ml.count; j++) if (scores[j] > scores[bi]) bi = j;
    Move m = ml.moves[bi]; int s = scores[bi];
    ml.moves[bi] = ml.moves[i]; scores[bi] = scores[i];
    ml.moves[i] = m; scores[i] = s;

    if (!in_chk) {
      int captured = p->board[TO(m)];
      if (IS_EP(m)) captured = MAKE_PIECE(p->side ^ 1, PAWN);
      if (!captured && !IS_PROMO(m)) continue;
      if (captured && see(p, m) < 0) continue;
      if (captured && stand + mat_value_of(captured) + 200 < alpha) continue;
    }
    Position *q = p;
    Undo u;
    int us = p->side;
    make_move(q, m, &u);
    if (is_square_attacked(q, king_sq(q, us), us ^ 1)) { unmake_move(q, m, &u); continue; }
    keys[ply + 1] = p->key;
    int sc = -qsearch(q, -beta, -alpha, ply + 1, keys);
    unmake_move(q, m, &u);
    if (g_search.stopped) return 0;
    if (sc > best) { best = sc; bestm = m; }
    if (sc > alpha) alpha = sc;
    if (alpha >= beta) break;
  }
  if (in_chk && best == -INF) return -MATE + ply;
  tt_store(p, 0, best, best >= beta ? TT_LOWER : TT_EXACT, bestm, ply);
  return best;
}

static int search(Position *p, int depth, int alpha, int beta, int ply, int can_null, uint64_t *keys) {
  if (depth <= 0) return qsearch(p, alpha, beta, ply, keys);
  g_search.nodes++;
  if ((g_search.nodes & 1023) == 0) {
    if (evi_stop_flag) { g_search.stopped = 1; return 0; }
    if (g_search.hard_ms && evi_now_ms() - g_search.start_ms >= g_search.hard_ms) { g_search.stopped = 1; return 0; }
    if (g_stop_on_nodes && (int)g_search.nodes >= g_stop_on_nodes) { g_search.stopped = 1; return 0; }
    if (g_search.soft_ms && evi_now_ms() - g_search.start_ms >= g_search.soft_ms) { g_search.stopped = 1; return 0; }
  }
  if (ply >= MAX_PLY - 1) return evaluate(p);
  g_pv_len[ply] = 0;
  if (ply > g_search.seldepth) g_search.seldepth = ply;
  if (is_draw(p, keys, ply)) return 0;
  int in_chk = in_check(p);
  if (in_chk && ply < 64) depth++; /* cap extensions so check chains can't balloon */

  Move ttmove = MOVE_NONE;
  int tts = tt_probe(p, depth, alpha, beta, ply, &ttmove);
  if (tts) return tts;

  int is_pv = beta - alpha > 1;
  int static_eval = in_chk ? -INF : evaluate(p);

  if (!is_pv && !in_chk && depth <= 6 && static_eval - 85 * depth >= beta)
    return static_eval;

  if (can_null && !is_pv && !in_chk && depth >= 3 && static_eval >= beta && has_nonpawn_material(p, p->side)) {
    int old_ep, old_hm;
    uint64_t old_key;
    int R = 2 + depth / 5;
    make_null(p, &old_ep, &old_key, &old_hm);
    keys[ply + 1] = p->key;
    int sc = -search(p, depth - R, -beta, -beta + 1, ply + 1, 0, keys);
    unmake_null(p, old_ep, old_key, old_hm);
    if (g_search.stopped) return 0;
    if (sc >= beta) return sc;
  }

  MoveList ml;
  gen_moves(p, &ml);
  int scores[MAX_MOVES];
  int legal = 0;
  int best = -INF;
  Move bestm = MOVE_NONE;

  for (int i = 0; i < ml.count; i++) {
    Move m = ml.moves[i];
    int sc = 0;
    int captured = p->board[TO(m)];
    if (IS_EP(m)) captured = MAKE_PIECE(p->side ^ 1, PAWN);
    if (m == ttmove) sc += 2000000;
    if (captured) {
      /* SEE-aware ordering: winning captures above quiet-ish losing ones */
      sc += 100000 + 10 * mat_value_of(captured) - mat_value_of(p->board[FROM(m)]);
      if (see(p, m) >= 0) sc += 50000;
    }
    if (IS_PROMO(m)) sc += 90000;
    if (!captured && !IS_PROMO(m)) {
      if (m == g_killers[0][ply]) sc += 90000;
      else if (m == g_killers[1][ply]) sc += 80000;
      else if (ply > 0 && m == g_counter[p->side][FROM(g_move_stack[ply - 1])][TO(g_move_stack[ply - 1])]) sc += 70000;
      else sc += g_history[p->side][FROM(m)][TO(m)];
    }
    scores[i] = sc;
  }

  int moves_searched = 0;
  for (int i = 0; i < ml.count; i++) {
    int bi = i;
    for (int j = i + 1; j < ml.count; j++) if (scores[j] > scores[bi]) bi = j;
    Move m = ml.moves[bi]; int osc = scores[bi];
    ml.moves[bi] = ml.moves[i]; scores[bi] = scores[i];
    ml.moves[i] = m; scores[i] = osc;

    if (!in_chk && legal > 0) {
      int cap = p->board[TO(m)];
      if (IS_EP(m)) cap = MAKE_PIECE(p->side ^ 1, PAWN);
      int quiet_m = !cap && !IS_PROMO(m);
      /* late move pruning: quiets at low depth after enough moves */
      if (quiet_m && depth <= 4 && moves_searched >= 4 + depth * depth * 2) continue;
      /* prune clearly losing captures at low depth */
      if (cap && depth <= 5 && see(p, m) < 0) continue;
    }

    Position *q = p;
    Undo u;
    int us = p->side;
    make_move(q, m, &u);
    if (is_square_attacked(q, king_sq(q, us), us ^ 1)) { unmake_move(q, m, &u); continue; }
    legal++;
    g_move_stack[ply] = m;
    int captured = u.captured;
    int quiet = !captured && !IS_PROMO(m);
    int gives_check = in_check(q);

    int new_depth = depth - 1;
    int score;
    if (moves_searched == 0) {
      keys[ply + 1] = p->key;
      score = -search(q, new_depth, -beta, -alpha, ply + 1, 1, keys);
    } else {
      int reduction = 0;
      if (quiet && depth >= 3 && moves_searched >= 4 && !in_chk && !gives_check && !is_pv) {
        reduction = 1 + (moves_searched >= 8) + (depth >= 8);
        reduction = min_i(reduction, new_depth - 1);
      } else if (quiet && depth >= 3 && moves_searched >= 3 && !in_chk && !gives_check) {
        reduction = 1;
        reduction = min_i(reduction, new_depth - 1);
      }
      keys[ply + 1] = p->key;
      score = -search(q, new_depth - reduction, -alpha - 1, -alpha, ply + 1, 1, keys);
      if (score > alpha && reduction) {
        score = -search(q, new_depth, -alpha - 1, -alpha, ply + 1, 1, keys);
      }
      if (score > alpha && score < beta) {
        score = -search(q, new_depth, -beta, -alpha, ply + 1, 1, keys);
      }
    }
    unmake_move(q, m, &u);
    if (g_search.stopped) return 0;
    moves_searched++;

    if (score > best) { best = score; bestm = m; }
    if (score > alpha) {
      alpha = score;
      if (is_pv) update_pv(ply, m);
      if (alpha >= beta) {
        if (quiet) {
          if (g_killers[0][ply] != m) {
            g_killers[1][ply] = g_killers[0][ply];
            g_killers[0][ply] = m;
          }
          if (ply > 0) g_counter[p->side][FROM(g_move_stack[ply - 1])][TO(g_move_stack[ply - 1])] = m;
          int bonus = depth * depth;
          g_history[p->side][FROM(m)][TO(m)] += bonus;
          if (g_history[p->side][FROM(m)][TO(m)] > 1000000)
            for (int a = 0; a < 2; a++) for (int b = 0; b < 64; b++) for (int c = 0; c < 64; c++) g_history[a][b][c] /= 2;
        }
        break;
      }
    }
  }

  if (!legal) return in_chk ? -MATE + ply : 0;
  tt_store(p, depth, best, best >= beta ? TT_LOWER : (best > alpha ? TT_EXACT : TT_UPPER), bestm, ply);
  return best;
}

static int mat_value_of(int piece) {
  switch (PIECE_TYPE(piece)) {
    case PAWN: return 100;
    case KNIGHT: return 320;
    case BISHOP: return 330;
    case ROOK: return 500;
    case QUEEN: return 950;
    case KING: return 10000;
  }
  return 0;
}

int perft(Position *p, int depth) {
  if (depth == 0) return 1;
  MoveList ml;
  gen_moves(p, &ml);
  int total = 0;
  for (int i = 0; i < ml.count; i++) {
    Undo u;
    make_move(p, ml.moves[i], &u);
    if (!is_square_attacked(p, king_sq(p, p->side ^ 1), p->side)) total += perft(p, depth - 1);
    unmake_move(p, ml.moves[i], &u);
  }
  return total;
}

/* ---------------- root ---------------- */

typedef struct { Move move; int score; int pv_len; Move pv[32]; } RootMove;
static RootMove g_roots[MAX_MOVES];
static int g_root_count;

static void append(char *buf, int cap, int *n, const char *s) {
  while (*s && *n < cap - 1) buf[(*n)++] = *s++;
  buf[*n] = 0;
}
static void append_int(char *buf, int cap, int *n, int64_t v) {
  char tmp[24];
  evi_format_i64(tmp, sizeof tmp, v);
  append(buf, cap, n, tmp);
}

static int score_to_mate(int score) {
  if (score > MATE_IN_MAX) return (MATE - score + 1) / 2;
  if (score < -MATE_IN_MAX) return -(MATE + score + 1) / 2;
  return 0;
}

static void print_info(int depth, int multipv, int alpha_beta, int move_idx) {
  char buf[1024];
  int n = 0;
  append(buf, sizeof buf, &n, "info depth ");
  append_int(buf, sizeof buf, &n, depth);
  append(buf, sizeof buf, &n, " seldepth ");
  append_int(buf, sizeof buf, &n, g_search.seldepth);
  if (multipv > 1) { append(buf, sizeof buf, &n, " multipv "); append_int(buf, sizeof buf, &n, move_idx + 1); }
  append(buf, sizeof buf, &n, " score ");
  int mate = score_to_mate(alpha_beta);
  if (mate) { append(buf, sizeof buf, &n, "mate "); append_int(buf, sizeof buf, &n, mate); }
  else { append(buf, sizeof buf, &n, "cp "); append_int(buf, sizeof buf, &n, alpha_beta); }
  if (g_show_wdl) {
    /* cheap logistic approximation, wdl in permille */
    int cp = clamp_i(alpha_beta, -1200, 1200);
    int w = 500 + cp / 3;
    w = clamp_i(w, 30, 970);
    int l = 1000 - w;
    append(buf, sizeof buf, &n, " wdl ");
    append_int(buf, sizeof buf, &n, w);
    append(buf, sizeof buf, &n, " ");
    append_int(buf, sizeof buf, &n, 0);
    append(buf, sizeof buf, &n, " ");
    append_int(buf, sizeof buf, &n, l);
  }
  append(buf, sizeof buf, &n, " nodes ");
  append_int(buf, sizeof buf, &n, (int64_t)g_search.nodes);
  uint64_t el = evi_now_ms() - g_search.start_ms;
  if (el < 1) el = 1;
  append(buf, sizeof buf, &n, " nps ");
  append_int(buf, sizeof buf, &n, (int64_t)(g_search.nodes * 1000 / el));
  int hashfull = 0;
  if (g_tt_count) {
    int lim = g_tt_count < 1000 ? (int)g_tt_count : 1000;
    for (int i = 0; i < lim; i++) if (g_tt[i].age == g_age && g_tt[i].flag) hashfull++;
    hashfull = hashfull * 1000 / (lim ? lim : 1);
  }
  append(buf, sizeof buf, &n, " hashfull ");
  append_int(buf, sizeof buf, &n, hashfull);
  append(buf, sizeof buf, &n, " time ");
  append_int(buf, sizeof buf, &n, (int64_t)el);
  append(buf, sizeof buf, &n, " pv");
  RootMove *rm = &g_roots[move_idx];
  {
    char mb[8];
    move_to_uci(rm->move, mb);
    append(buf, sizeof buf, &n, " ");
    append(buf, sizeof buf, &n, mb);
  }
  for (int i = 0; i < rm->pv_len; i++) {
    char mb[8];
    move_to_uci(rm->pv[i], mb);
    append(buf, sizeof buf, &n, " ");
    append(buf, sizeof buf, &n, mb);
  }
  evi_emit(buf);
}

static void sort_roots(void) {
  for (int i = 0; i < g_root_count; i++) {
    int bi = i;
    for (int j = i + 1; j < g_root_count; j++) if (g_roots[j].score > g_roots[bi].score) bi = j;
    RootMove tmp = g_roots[i]; g_roots[i] = g_roots[bi]; g_roots[bi] = tmp;
  }
}

void search_go(const Position *root_pos, const GoParams *go) {
  evi_memset(&g_search, 0, sizeof g_search);
  g_search.start_ms = evi_now_ms();
  g_search.best = MOVE_NONE;
  g_max_depth = go->depth > 0 ? go->depth : 128;
  g_stop_on_nodes = go->nodes > 0 ? go->nodes : 0;
  evi_stop_flag = 0;

  uint64_t alloc = 0;
  if (go->movetime > 0) {
    alloc = (uint64_t)go->movetime;
  } else if (go->wtime > 0 || go->btime > 0) {
    int t = root_pos->side == WHITE ? go->wtime : go->btime;
    int inc = root_pos->side == WHITE ? go->winc : go->binc;
    if (t < 1) t = 1;
    alloc = (uint64_t)(t / 28 + inc * 3 / 4);
    if (go->movestogo > 0) alloc = (uint64_t)(t / (go->movestogo + 1) + inc / 2);
    if (alloc < 5) alloc = 5;
    if (alloc > (uint64_t)t) alloc = (uint64_t)t;
  }
  g_search.hard_ms = alloc;
  g_search.soft_ms = alloc ? alloc * 8 / 10 : 0;
  if (go->infinite) { g_search.hard_ms = 0; g_search.soft_ms = 0; }

  Position pos = *root_pos;
  nnue_refresh_position(&pos);

  uint64_t keys[MAX_PLY + 8];
  keys[0] = pos.key;
  int multipv = go->multi_pv > 0 ? go->multi_pv : 1;

  MoveList ml;
  gen_moves(&pos, &ml);
  g_root_count = 0;
  for (int i = 0; i < ml.count && g_root_count < MAX_MOVES; i++) {
    if (!is_legal_after(&pos, ml.moves[i])) continue;
    g_roots[g_root_count].move = ml.moves[i];
    g_roots[g_root_count].score = -INF;
    g_roots[g_root_count].pv_len = 0;
    g_root_count++;
  }
  if (g_root_count == 0) {
    evi_emit("info depth 0 score mate 0");
    evi_emit("bestmove 0000");
    return;
  }

  /* only one legal move: don't burn the clock thinking about it */
  if (g_root_count == 1) {
    char mb[8];
    move_to_uci(g_roots[0].move, mb);
    evi_emit("info depth 0 score cp 0");
    char line[32];
    int ln = 0;
    append(line, sizeof line, &ln, "bestmove ");
    append(line, sizeof line, &ln, mb);
    evi_emit(line);
    g_search.best = g_roots[0].move;
    return;
  }

  int completed_depth = 0;
  int prev_score = 0;
  for (int depth = 1; depth <= g_max_depth; depth++) {
    int delta = 25;
    int alpha = -INF, beta = INF;
    int aspire = depth >= 5 && multipv == 1;
    if (aspire) { alpha = prev_score - delta; beta = prev_score + delta; }
    int fail = 0;
    for (;;) {
      int a = alpha;
      for (int i = 0; i < g_root_count; i++) {
        if (evi_stop_flag) { g_search.stopped = 1; break; }
        Position *q = &pos;
        Undo u;
        make_move(q, g_roots[i].move, &u);
        keys[1] = q->key;
        int score;
        if (multipv > 1) {
          score = -search(q, depth - 1, -INF, INF, 1, 1, keys);
        } else if (i == 0) {
          score = -search(q, depth - 1, -beta, -a, 1, 1, keys);
        } else {
          score = -search(q, depth - 1, -a - 1, -a, 1, 1, keys);
          if (score > a && score < beta) score = -search(q, depth - 1, -beta, -a, 1, 1, keys);
        }
        unmake_move(q, g_roots[i].move, &u);
        if (g_search.stopped) break;
        g_roots[i].score = score;
        g_roots[i].pv_len = g_pv_len[1];
        for (int j = 0; j < g_pv_len[1] && j < 31; j++) g_roots[i].pv[j] = g_pv_table[1][j];
        if (score > a) a = score;
      }
      if (g_search.stopped) break;
      sort_roots();
      if (!aspire || fail >= 3) break;
      /* aspiration fail: widen the window and re-search the same depth */
      if (g_roots[0].score <= alpha) { alpha -= delta; delta *= 2; fail++; }
      else if (g_roots[0].score >= beta) { beta += delta; delta *= 2; fail++; }
      else break;
    }
    if (g_search.stopped) break;
    sort_roots();
    completed_depth = depth;
    prev_score = g_roots[0].score;

    int shown = multipv < g_root_count ? multipv : g_root_count;
    for (int i = 0; i < shown; i++) print_info(depth, multipv, g_roots[i].score, i);

    if (g_search.soft_ms && evi_now_ms() - g_search.start_ms >= g_search.soft_ms) break;
    if (go->mate > 0 && ((g_roots[0].score > MATE_IN_MAX && score_to_mate(g_roots[0].score) <= go->mate) ||
                         (g_roots[0].score < -MATE_IN_MAX && -score_to_mate(g_roots[0].score) <= go->mate))) break;
  }

  if (g_root_count == 0) { evi_emit("bestmove 0000"); return; }

  int choice = 0;
  if (g_limit_strength && multipv == 1) {
    int margin = (3500 - g_uci_elo) / 3;
    margin = clamp_i(margin, 10, 700);
    int best = g_roots[0].score;
    int n = 1;
    while (n < g_root_count && g_roots[n].score >= best - margin) n++;
    uint64_t r = rng_next() % (uint64_t)n;
    choice = (int)r;
  } else if (g_skill < 20 && multipv == 1) {
    int margin = (20 - g_skill) * 35;
    int best = g_roots[0].score;
    int n = 1;
    while (n < g_root_count && g_roots[n].score >= best - margin) n++;
    choice = (int)(rng_next() % (uint64_t)n);
  }
  Move bestm = g_roots[choice].move;
  g_search.best = bestm;
  char buf[64];
  move_to_uci(bestm, buf);
  char line[80];
  int n = 0;
  append(line, sizeof line, &n, "bestmove ");
  append(line, sizeof line, &n, buf);
  evi_emit(line);
  (void)completed_depth;
  (void)prev_score;
}
