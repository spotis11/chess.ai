#include "engine.h"
#include "eval.h"
#include "movegen.h"
#include "nnue.h"
#include "search.h"
#include "util.h"

char g_weights_path[512] = {0};

static Position g_pos;
static uint64_t g_game_keys[2048];
static int g_game_len = 0;

void engine_set_weights_path(const char *path) {
  if (!path) return;
  int n = 0;
  while (path[n] && n < 511) { g_weights_path[n] = path[n]; n++; }
  g_weights_path[n] = 0;
}

void engine_init(void) {
  bb_init();
  board_init();
  eval_init();
  search_init();
  pos_start(&g_pos);
  g_game_keys[0] = g_pos.key;
  g_game_len = 1;
  if (g_weights_path[0]) {
    evi_load_weights_file(g_weights_path);
  } else {
    static const char *candidates[] = {
      "evi.nnue",
      "evi/evi.nnue",
      "engines/evim1/evi.nnue",
      "../engines/evim1/evi.nnue",
      "evi-lite.nnue",
      "engines/evim1lite/evi-lite.nnue"
    };
    for (int i = 0; i < 6; i++) {
      if (evi_load_weights_file(candidates[i]) == 0) break;
    }
  }
  nnue_refresh_position(&g_pos);
}

static const char *skip_ws(const char *s) {
  while (*s == ' ' || *s == '\t' || *s == '\r' || *s == '\n') s++;
  return s;
}

static int starts(const char *s, const char *prefix) {
  while (*prefix) { if (*s != *prefix) return 0; s++; prefix++; }
  return 1;
}

static const char *next_token(const char *s, char *out, int cap) {
  s = skip_ws(s);
  int n = 0;
  while (*s && *s != ' ' && *s != '\t' && *s != '\r' && *s != '\n') {
    if (n < cap - 1) out[n++] = *s;
    s++;
  }
  out[n] = 0;
  return s;
}

static void push_key(const Position *p) {
  if (g_game_len < 2048) g_game_keys[g_game_len++] = p->key;
}

void engine_handle_line(char *line) {
  const char *s = skip_ws(line);
  char tok[64];
  s = next_token(s, tok, sizeof tok);

  if (evi_strcmp(tok, "uci") == 0) {
    evi_emit("id name Evi M1");
    evi_emit("id author olliE / spotis11");
    evi_emit("option name Hash type spin default 256 min 1 max 4096");
    evi_emit("option name Threads type spin default 1 min 1 max 1");
    evi_emit("option name MultiPV type spin default 1 min 1 max 32");
    evi_emit("option name Ponder type check default false");
    evi_emit("option name UCI_ShowWDL type check default false");
    evi_emit("option name Move Overhead type spin default 10 min 0 max 5000");
    evi_emit("option name Skill Level type spin default 20 min 0 max 20");
    evi_emit("option name UCI_LimitStrength type check default false");
    evi_emit("option name UCI_Elo type spin default 3500 min 600 max 3500");
    evi_emit("option name EvalFile type string default evi.nnue");
    evi_emit("uciok");
    return;
  }
  if (evi_strcmp(tok, "isready") == 0) { evi_emit("readyok"); return; }
  if (evi_strcmp(tok, "ucinewgame") == 0) {
    search_clear();
    pos_start(&g_pos);
    nnue_refresh_position(&g_pos);
    g_game_keys[0] = g_pos.key;
    g_game_len = 1;
    return;
  }
  if (evi_strcmp(tok, "debug") == 0) return;
  if (evi_strcmp(tok, "setoption") == 0) {
    char name[128] = {0}, value[512] = {0};
    const char *p = s;
    char t[64];
    p = next_token(p, t, sizeof t);
    if (evi_strcmp(t, "name") == 0) {
      int n = 0;
      while (*p) {
        /* stop at " value " */
        const char *q = p;
        while (*q == ' ') q++;
        if (starts(q, "value")) {
          int k = 5;
          if (q[k] == ' ' || q[k] == 0) break;
        }
        char c = *p++;
        if (n < 127) name[n++] = c;
      }
      name[n] = 0;
      while (n > 0 && (name[n - 1] == ' ' || name[n - 1] == '\t')) name[--n] = 0;
      p = skip_ws(p);
      if (starts(p, "value")) { p += 5; }
      int m = 0;
      p = skip_ws(p);
      while (*p && m < 511) value[m++] = *p++;
      value[m] = 0;
      int vn = m;
      while (vn > 0 && (value[vn - 1] == ' ' || value[vn - 1] == '\n' || value[vn - 1] == '\r')) value[--vn] = 0;
    }
    if (evi_strcmp(name, "Hash") == 0) search_set_hash(evi_atoi(value));
    else if (evi_strcmp(name, "MultiPV") == 0) { /* stored per go by uci caller */ }
    else if (evi_strcmp(name, "EvalFile") == 0 || evi_strcmp(name, "Weights File") == 0) {
      engine_set_weights_path(value);
      evi_load_weights_file(value);
      nnue_refresh_position(&g_pos);
    }
    else if (evi_strcmp(name, "UCI_ShowWDL") == 0) {
      int on = starts(value, "true");
      static int show = 0, lim = 0, elo = 3500, skill = 20;
      show = on;
      search_set_options(lim, elo, skill, show);
    }
    else if (evi_strcmp(name, "UCI_LimitStrength") == 0) {
      static int show = 0, lim = 0, elo = 3500, skill = 20;
      lim = starts(value, "true");
      search_set_options(lim, elo, skill, show);
    }
    else if (evi_strcmp(name, "UCI_Elo") == 0) {
      static int show = 0, lim = 0, elo = 3500, skill = 20;
      elo = evi_atoi(value);
      search_set_options(lim, elo, skill, show);
    }
    else if (evi_strcmp(name, "Skill Level") == 0) {
      static int show = 0, lim = 0, elo = 3500, skill = 20;
      skill = evi_atoi(value);
      search_set_options(lim, elo, skill, show);
    }
    return;
  }
  if (evi_strcmp(tok, "position") == 0) {
    char t[32];
    s = next_token(s, t, sizeof t);
    if (evi_strcmp(t, "startpos") == 0) {
      pos_start(&g_pos);
      nnue_refresh_position(&g_pos);
      g_game_len = 0;
      push_key(&g_pos);
      /* leave s pointing at "moves ..." so the shared parser below picks it up */
    } else if (evi_strcmp(t, "fen") == 0) {
      char fen[256] = {0};
      int n = 0;
      const char *p = s;
      while (*p) {
        const char *q = skip_ws(p);
        if (starts(q, "moves")) break;
        char c = *p++;
        if (n < 255) fen[n++] = c;
      }
      fen[n] = 0;
      pos_from_fen(&g_pos, fen);
      nnue_refresh_position(&g_pos);
      g_game_len = 0;
      push_key(&g_pos);
      s = p;
    } else {
      return;
    }
    const char *moves = s;
    const char *mw = 0;
    for (const char *p = moves; *p; p++) if (starts(p, "moves")) { mw = p; break; }
    if (mw) {
      const char *p = mw + 5;
      char mtok[16];
      while (1) {
        p = next_token(p, mtok, sizeof mtok);
        if (!mtok[0]) break;
        Move m = uci_to_move(&g_pos, mtok);
        if (!m) break;
        Undo u;
        make_move(&g_pos, m, &u);
        push_key(&g_pos);
      }
    }
    return;
  }
  if (evi_strcmp(tok, "go") == 0) {
    GoParams go;
    evi_memset(&go, 0, sizeof go);
    go.multi_pv = 1;
    const char *p = s;
    char t[64];
    while (1) {
      p = next_token(p, t, sizeof t);
      if (!t[0]) break;
      if (evi_strcmp(t, "depth") == 0) { p = next_token(p, t, sizeof t); go.depth = evi_atoi(t); }
      else if (evi_strcmp(t, "movetime") == 0) { p = next_token(p, t, sizeof t); go.movetime = evi_atoi(t); }
      else if (evi_strcmp(t, "wtime") == 0) { p = next_token(p, t, sizeof t); go.wtime = evi_atoi(t); }
      else if (evi_strcmp(t, "btime") == 0) { p = next_token(p, t, sizeof t); go.btime = evi_atoi(t); }
      else if (evi_strcmp(t, "winc") == 0) { p = next_token(p, t, sizeof t); go.winc = evi_atoi(t); }
      else if (evi_strcmp(t, "binc") == 0) { p = next_token(p, t, sizeof t); go.binc = evi_atoi(t); }
      else if (evi_strcmp(t, "movestogo") == 0) { p = next_token(p, t, sizeof t); go.movestogo = evi_atoi(t); }
      else if (evi_strcmp(t, "nodes") == 0) { p = next_token(p, t, sizeof t); go.nodes = evi_atoi(t); }
      else if (evi_strcmp(t, "mate") == 0) { p = next_token(p, t, sizeof t); go.mate = evi_atoi(t); }
      else if (evi_strcmp(t, "infinite") == 0) go.infinite = 1;
      else if (evi_strcmp(t, "multipv") == 0) { p = next_token(p, t, sizeof t); go.multi_pv = evi_atoi(t); }
    }
    search_go(&g_pos, &go);
    return;
  }
  if (evi_strcmp(tok, "stop") == 0) { evi_stop_flag = 1; return; }
  if (evi_strcmp(tok, "quit") == 0) { evi_stop_flag = 1; return; }
  if (evi_strcmp(tok, "d") == 0 || evi_strcmp(tok, "print") == 0) {
    char fen[256];
    pos_to_fen(&g_pos, fen, sizeof fen);
    evi_emit(fen);
    MoveList ml;
    gen_moves(&g_pos, &ml);
    char line[512];
    int n = 0;
    const char *pre = "moves";
    while (*pre) line[n++] = *pre++;
    for (int i = 0; i < ml.count; i++) {
      if (!is_legal_after(&g_pos, ml.moves[i])) continue;
      char mb[8];
      move_to_uci(ml.moves[i], mb);
      line[n++] = ' ';
      for (int k = 0; mb[k]; k++) line[n++] = mb[k];
    }
    line[n] = 0;
    evi_emit(line);
    return;
  }
  if (evi_strcmp(tok, "eval") == 0) {
    char buf[64];
    int cp = evaluate(&g_pos);
    int n = 0;
    buf[n++] = 'e'; buf[n++] = 'v'; buf[n++] = 'a'; buf[n++] = 'l'; buf[n++] = ' ';
    int m = evi_format_i64(buf + n, sizeof buf - n, cp);
    buf[n + m] = 0;
    evi_emit(buf);
    return;
  }
  if (evi_strcmp(tok, "perft") == 0) {
    char t[32];
    s = next_token(s, t, sizeof t);
    int d = evi_atoi(t);
    if (d < 0) d = 0;
    uint64_t start = evi_now_ms();
    int nodes = perft(&g_pos, d);
    char buf[128];
    int n = 0;
    const char *pre = "perft ";
    while (*pre) buf[n++] = *pre++;
    n += evi_format_i64(buf + n, sizeof buf - n, d);
    buf[n++] = ' ';
    n += evi_format_i64(buf + n, sizeof buf - n, nodes);
    buf[n++] = ' ';
    uint64_t el = evi_now_ms() - start;
    n += evi_format_i64(buf + n, sizeof buf - n, (int64_t)el);
    buf[n++] = 'm'; buf[n++] = 's';
    buf[n] = 0;
    evi_emit(buf);
    return;
  }
  if (evi_strcmp(tok, "bench") == 0) {
    /* small fixed suite for reproducible nps checks */
    static const char *fens[] = {
      "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
      "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1",
      "8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1",
      "r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1",
      "rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8"
    };
    GoParams go;
    evi_memset(&go, 0, sizeof go);
    go.depth = 12;
    go.multi_pv = 1;
    uint64_t total = 0;
    for (int i = 0; i < 5; i++) {
      pos_from_fen(&g_pos, fens[i]);
      nnue_refresh_position(&g_pos);
      uint64_t t0 = evi_now_ms();
      search_go(&g_pos, &go);
      total += g_search.nodes;
      evi_emit("info string bench position done");
      (void)t0;
    }
    char buf[96];
    int n = 0;
    const char *pre = "info string bench nodes ";
    while (*pre) buf[n++] = *pre++;
    n += evi_format_i64(buf + n, sizeof buf - n, (int64_t)total);
    buf[n] = 0;
    evi_emit(buf);
    return;
  }
}
