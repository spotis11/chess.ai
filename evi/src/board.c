#include "board.h"
#include "nnue.h"
#include "util.h"

uint64_t g_zobrist_piece[16][64];
uint64_t g_zobrist_castle[16];
uint64_t g_zobrist_ep[8];
uint64_t g_zobrist_side;

static uint64_t seed = 0x1234567887654321ull;
static uint64_t next_rand(void) {
  seed ^= seed >> 12; seed ^= seed << 25; seed ^= seed >> 27;
  return seed * 2685821657736338717ull;
}

void board_init(void) {
  for (int p = 0; p < 16; p++) for (int s = 0; s < 64; s++) g_zobrist_piece[p][s] = next_rand();
  for (int i = 0; i < 16; i++) g_zobrist_castle[i] = next_rand();
  for (int i = 0; i < 8; i++) g_zobrist_ep[i] = next_rand();
  g_zobrist_side = next_rand();
}

static void put_piece(Position *p, int sq, int piece) {
  p->board[sq] = (uint8_t)piece;
  if (piece) {
    p->pieces[piece] |= 1ull << sq;
    p->occ[PIECE_COLOR(piece)] |= 1ull << sq;
    p->all |= 1ull << sq;
    p->key ^= g_zobrist_piece[piece][sq];
  }
}
static void clear_square(Position *p, int sq) {
  int piece = p->board[sq];
  if (!piece) return;
  p->pieces[piece] &= ~(1ull << sq);
  p->occ[PIECE_COLOR(piece)] &= ~(1ull << sq);
  p->all &= ~(1ull << sq);
  p->board[sq] = 0;
  p->key ^= g_zobrist_piece[piece][sq];
}

void pos_start(Position *p) {
  evi_memset(p, 0, sizeof *p);
  pos_from_fen(p, "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1");
}

int pos_from_fen(Position *p, const char *fen) {
  evi_memset(p, 0, sizeof *p);
  p->ep = -1;
  const char *s = fen;
  while (*s == ' ' || *s == '\t') s++;
  int rank = 7, file = 0;
  while (*s && *s != ' ') {
    char c = *s++;
    if (c == '/') { rank--; file = 0; continue; }
    if (c >= '1' && c <= '8') { file += c - '0'; continue; }
    int piece = 0;
    switch (c) {
      case 'P': piece = WP; break; case 'N': piece = WN; break; case 'B': piece = WB; break;
      case 'R': piece = WR; break; case 'Q': piece = WQ; break; case 'K': piece = WK; break;
      case 'p': piece = BP; break; case 'n': piece = BN; break; case 'b': piece = BB; break;
      case 'r': piece = BR; break; case 'q': piece = BQ; break; case 'k': piece = BK; break;
      default: return 0;
    }
    if (rank < 0 || rank > 7 || file < 0 || file > 7) return 0;
    put_piece(p, SQUARE(file, rank), piece);
    file++;
  }
  while (*s == ' ') s++;
  p->side = (*s == 'b') ? BLACK : WHITE;
  if (p->side == BLACK) p->key ^= g_zobrist_side;
  while (*s && *s != ' ') s++;
  while (*s == ' ') s++;
  p->castling = 0;
  if (*s == '-') { s++; }
  else {
    while (*s && *s != ' ') {
      if (*s == 'K') p->castling |= CR_WK;
      else if (*s == 'Q') p->castling |= CR_WQ;
      else if (*s == 'k') p->castling |= CR_BK;
      else if (*s == 'q') p->castling |= CR_BQ;
      s++;
    }
  }
  p->key ^= g_zobrist_castle[p->castling];
  while (*s == ' ') s++;
  if (*s != '-') {
    int f = s[0] - 'a', r = s[1] - '1';
    if (f < 0 || f > 7 || r < 0 || r > 7) return 0;
    p->ep = (int8_t)SQUARE(f, r);
    p->key ^= g_zobrist_ep[f];
    s += 2;
  } else s++;
  while (*s == ' ') s++;
  p->halfmove = 0;
  while (*s >= '0' && *s <= '9') { p->halfmove = p->halfmove * 10 + (*s - '0'); s++; }
  while (*s == ' ') s++;
  p->fullmove = 0;
  while (*s >= '0' && *s <= '9') { p->fullmove = p->fullmove * 10 + (*s - '0'); s++; }
  if (p->fullmove < 1) p->fullmove = 1;
  if (king_sq(p, WHITE) < 0 || king_sq(p, BLACK) < 0) return 0;
  return 1;
}

void pos_to_fen(const Position *p, char *out, int cap) {
  static const char chars[15] = {0, 'P','N','B','R','Q','K',0,0,'p','n','b','r','q','k'};
  int n = 0;
  for (int r = 7; r >= 0; r--) {
    int empty = 0;
    for (int f = 0; f < 8; f++) {
      int piece = p->board[SQUARE(f, r)];
      if (!piece) { empty++; continue; }
      if (empty) { if (n < cap - 1) out[n++] = (char)('0' + empty); empty = 0; }
      if (n < cap - 1) out[n++] = chars[piece];
    }
    if (empty && n < cap - 1) out[n++] = (char)('0' + empty);
    if (r && n < cap - 1) out[n++] = '/';
  }
  if (n < cap - 2) out[n++] = ' ';
  if (n < cap - 2) out[n++] = p->side == WHITE ? 'w' : 'b';
  if (n < cap - 2) out[n++] = ' ';
  if (!p->castling) { if (n < cap - 1) out[n++] = '-'; }
  else {
    if (p->castling & CR_WK) { if (n < cap - 1) out[n++] = 'K'; }
    if (p->castling & CR_WQ) { if (n < cap - 1) out[n++] = 'Q'; }
    if (p->castling & CR_BK) { if (n < cap - 1) out[n++] = 'k'; }
    if (p->castling & CR_BQ) { if (n < cap - 1) out[n++] = 'q'; }
  }
  if (n < cap - 2) out[n++] = ' ';
  if (p->ep >= 0) {
    if (n < cap - 2) out[n++] = (char)('a' + FILE_OF(p->ep));
    if (n < cap - 2) out[n++] = (char)('1' + RANK_OF(p->ep));
  } else if (n < cap - 1) out[n++] = '-';
  if (n < cap - 2) out[n++] = ' ';
  n += evi_format_i64(out + n, cap - n, p->halfmove);
  if (n < cap - 2) out[n++] = ' ';
  n += evi_format_i64(out + n, cap - n, p->fullmove);
  out[n] = 0;
}

Bitboard attackers_to(const Position *p, int sq, Bitboard occ) {
  Bitboard att = 0;
  att |= g_pawn_att[WHITE][sq] & p->pieces[BP];
  att |= g_pawn_att[BLACK][sq] & p->pieces[WP];
  att |= g_knight_att[sq] & (p->pieces[WN] | p->pieces[BN]);
  att |= g_king_att[sq] & (p->pieces[WK] | p->pieces[BK]);
  att |= bb_bishop_att(sq, occ) & (p->pieces[WB] | p->pieces[BB] | p->pieces[WQ] | p->pieces[BQ]);
  att |= bb_rook_att(sq, occ) & (p->pieces[WR] | p->pieces[BR] | p->pieces[WQ] | p->pieces[BQ]);
  return att;
}

int is_square_attacked(const Position *p, int sq, int by) {
  if (g_pawn_att[by ^ 1][sq] & p->pieces[MAKE_PIECE(by, PAWN)]) return 1;
  if (g_knight_att[sq] & p->pieces[MAKE_PIECE(by, KNIGHT)]) return 1;
  if (g_king_att[sq] & p->pieces[MAKE_PIECE(by, KING)]) return 1;
  Bitboard bq = p->pieces[MAKE_PIECE(by, BISHOP)] | p->pieces[MAKE_PIECE(by, QUEEN)];
  if (bq && (bb_bishop_att(sq, p->all) & bq)) return 1;
  Bitboard rq = p->pieces[MAKE_PIECE(by, ROOK)] | p->pieces[MAKE_PIECE(by, QUEEN)];
  if (rq && (bb_rook_att(sq, p->all) & rq)) return 1;
  return 0;
}

int in_check(const Position *p) {
  return is_square_attacked(p, king_sq(p, p->side), p->side ^ 1);
}

int is_legal_after(const Position *p, Move m) {
  Position tmp = *p;
  Undo u;
  make_move(&tmp, m, &u);
  return !is_square_attacked(&tmp, king_sq(&tmp, p->side), p->side ^ 1);
}

uint64_t pos_key_after(const Position *p, Move m) {
  Position tmp = *p;
  Undo u;
  make_move(&tmp, m, &u);
  return tmp.key;
}

static void set_castling(Position *p, uint8_t rights) {
  p->key ^= g_zobrist_castle[p->castling];
  p->castling = rights;
  p->key ^= g_zobrist_castle[p->castling];
}

void make_move(Position *p, Move m, Undo *u) {
  u->castling = p->castling;
  u->ep = p->ep;
  u->halfmove = (uint16_t)p->halfmove;
  u->captured = 0;
  u->captured_sq = 0;
  u->king_moved = 0;

  int from = FROM(m), to = TO(m);
  int piece = p->board[from];
  int us = p->side, them = us ^ 1;
  int king_from = -1;

  if (p->ep >= 0) p->key ^= g_zobrist_ep[FILE_OF(p->ep)];
  p->ep = -1;
  p->key ^= g_zobrist_side;
  p->side = (uint8_t)them;

  int captured = 0;
  if (IS_EP(m)) {
    int cap_sq = SQUARE(FILE_OF(to), RANK_OF(from));
    captured = p->board[cap_sq];
    u->captured = (int16_t)captured;
    u->captured_sq = (uint8_t)cap_sq;
    clear_square(p, cap_sq);
  } else if (p->board[to]) {
    captured = p->board[to];
    u->captured = (int16_t)captured;
    u->captured_sq = (uint8_t)to;
    clear_square(p, to);
  }

  if (IS_CASTLE(m)) {
    int rook_from = to;
    int kside = FILE_OF(to) > FILE_OF(from);
    int king_to = from + (kside ? 2 : -2);
    int rook_to = from + (kside ? 1 : -1);
    clear_square(p, from);
    clear_square(p, rook_from);
    put_piece(p, king_to, MAKE_PIECE(us, KING));
    put_piece(p, rook_to, MAKE_PIECE(us, ROOK));
    u->king_moved = 1;
    king_from = from;
  } else {
    clear_square(p, from);
    if (IS_PROMO(m)) {
      put_piece(p, to, MAKE_PIECE(us, PROMO(m)));
    } else {
      put_piece(p, to, piece);
    }
    if (PIECE_TYPE(piece) == KING) { u->king_moved = 1; king_from = from; }
    if (IS_DOUBLE(m)) {
      int ep_sq = (from + to) / 2;
      p->ep = (int8_t)ep_sq;
      p->key ^= g_zobrist_ep[FILE_OF(ep_sq)];
    }
  }

  if (PIECE_TYPE(piece) == PAWN || captured) p->halfmove = 0;
  else p->halfmove++;
  if (us == BLACK) p->fullmove++;

  /* castling rights */
  uint8_t cr = p->castling;
  if (piece == WK) cr &= (uint8_t)~(CR_WK | CR_WQ);
  if (piece == BK) cr &= (uint8_t)~(CR_BK | CR_BQ);
  if (piece == WR && from == SQ_H1) cr &= (uint8_t)~CR_WK;
  if (piece == WR && from == SQ_A1) cr &= (uint8_t)~CR_WQ;
  if (piece == BR && from == SQ_H8) cr &= (uint8_t)~CR_BK;
  if (piece == BR && from == SQ_A8) cr &= (uint8_t)~CR_BQ;
  if (captured == WR && to == SQ_H1) cr &= (uint8_t)~CR_WK;
  if (captured == WR && to == SQ_A1) cr &= (uint8_t)~CR_WQ;
  if (captured == BR && to == SQ_H8) cr &= (uint8_t)~CR_BK;
  if (captured == BR && to == SQ_A8) cr &= (uint8_t)~CR_BQ;
  if (cr != p->castling) set_castling(p, cr);

  nnue_after_make(p, m, u);
  (void)king_from;
  (void)them;
}

void unmake_move(Position *p, Move m, const Undo *u) {
  int from = FROM(m), to = TO(m);
  int us = p->side ^ 1;
  nnue_before_unmake(p, m, u);
  p->side = (uint8_t)us;
  p->key ^= g_zobrist_side;
  p->fullmove -= (us == BLACK);
  p->halfmove = u->halfmove;

  if (p->ep >= 0) p->key ^= g_zobrist_ep[FILE_OF(p->ep)];
  p->ep = u->ep;
  if (p->ep >= 0) p->key ^= g_zobrist_ep[FILE_OF(p->ep)];

  if (IS_CASTLE(m)) {
    int rook_from = to;
    int kside = FILE_OF(to) > FILE_OF(from);
    int king_to = from + (kside ? 2 : -2);
    int rook_to = from + (kside ? 1 : -1);
    clear_square(p, king_to);
    clear_square(p, rook_to);
    put_piece(p, from, MAKE_PIECE(us, KING));
    put_piece(p, rook_from, MAKE_PIECE(us, ROOK));
  } else {
    int moved = p->board[to];
    clear_square(p, to);
    if (IS_PROMO(m)) moved = MAKE_PIECE(us, PAWN);
    put_piece(p, from, moved);
  }

  if (u->captured) {
    put_piece(p, u->captured_sq, u->captured);
  }
  set_castling(p, u->castling);
  if (u->king_moved) nnue_refresh_position(p);
}

int has_nonpawn_material(const Position *p, int c) {
  Bitboard b = p->occ[c] & ~(p->pieces[MAKE_PIECE(c, PAWN)] | p->pieces[MAKE_PIECE(c, KING)]);
  return b != 0;
}

int insufficient_material(const Position *p) {
  Bitboard minors = p->pieces[WN] | p->pieces[WB] | p->pieces[BN] | p->pieces[BB];
  if ((p->pieces[WP] | p->pieces[BP]) || (p->pieces[WR] | p->pieces[BR] |
      p->pieces[WQ] | p->pieces[BQ])) return 0;
  if (bb_popcount(minors) <= 1) return 1;
  if (bb_popcount(minors) == 2) {
    int a = bb_lsb(minors);
    int b = a;
    minors &= minors - 1;
    b = bb_lsb(minors);
    int pa = p->board[a], pb = p->board[b];
    if (pa != pb && PIECE_TYPE(pa) == BISHOP && PIECE_TYPE(pb) == BISHOP) {
      int color_a = (FILE_OF(a) + RANK_OF(a)) & 1;
      int color_b = (FILE_OF(b) + RANK_OF(b)) & 1;
      if (color_a == color_b) return 1;
    }
  }
  return 0;
}

static int see_value(int piece) {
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

int see(const Position *p, Move m) {
  int gain[32];
  int depth = 0;
  int from = FROM(m), to = TO(m);
  int piece = p->board[from];
  int captured = IS_EP(m) ? BP + (p->side == WHITE ? 0 : 0) : p->board[to];
  if (IS_EP(m)) captured = MAKE_PIECE(p->side ^ 1, PAWN);
  int sq = to;

  Bitboard occ = p->all & ~(1ull << from);
  if (IS_EP(m)) occ &= ~(1ull << SQUARE(FILE_OF(to), RANK_OF(from)));
  occ |= 1ull << to;

  gain[depth++] = captured ? see_value(captured) : 0;
  if (IS_PROMO(m)) gain[depth - 1] += see_value(MAKE_PIECE(p->side, PROMO(m))) - see_value(MAKE_PIECE(p->side, PAWN));
  if (IS_CASTLE(m)) return 0;

  Bitboard attackers = attackers_to(p, sq, occ);
  int side = p->side ^ 1;
  int current = PIECE_TYPE(piece);

  while (1) {
    Bitboard side_att = attackers & p->occ[side];
    if (!side_att) break;
    int lowest = -1;
    for (int t = PAWN; t <= KING; t++) {
      Bitboard b = side_att & p->pieces[MAKE_PIECE(side, t)];
      if (b) { lowest = bb_lsb(b); current = t; break; }
    }
    if (lowest < 0) break;
    gain[depth] = see_value(MAKE_PIECE(side, current)) - gain[depth - 1];
    depth++;
    occ &= ~(1ull << lowest);
    /* revealed sliders */
    attackers |= (bb_bishop_att(sq, occ) & (p->pieces[WB] | p->pieces[BB] | p->pieces[WQ] | p->pieces[BQ]));
    attackers |= (bb_rook_att(sq, occ) & (p->pieces[WR] | p->pieces[BR] | p->pieces[WQ] | p->pieces[BQ]));
    attackers &= occ;
    side ^= 1;
  }
  while (--depth > 0) {
    gain[depth - 1] = -max_i(-gain[depth - 1], gain[depth]);
  }
  return gain[0];
}
