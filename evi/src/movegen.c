#include "movegen.h"
#include "util.h"

static inline void add_move(MoveList *ml, Move m) {
  if (ml->count < MAX_MOVES) ml->moves[ml->count++] = m;
}

static void add_pawn_move(MoveList *ml, int from, int to, int promo_rank) {
  if (RANK_OF(to) == promo_rank) {
    add_move(ml, MOVE_PROMO(from, to, QUEEN));
    add_move(ml, MOVE_PROMO(from, to, ROOK));
    add_move(ml, MOVE_PROMO(from, to, BISHOP));
    add_move(ml, MOVE_PROMO(from, to, KNIGHT));
  } else {
    add_move(ml, MOVE(from, to));
  }
}

static void gen_pawns(const Position *p, MoveList *ml) {
  int us = p->side;
  Bitboard pawns = p->pieces[MAKE_PIECE(us, PAWN)];
  Bitboard occ = p->all;
  Bitboard enemies = p->occ[us ^ 1];
  int up = us == WHITE ? 8 : -8;
  int start_rank = us == WHITE ? 1 : 6;
  int promo_rank = us == WHITE ? 7 : 0;

  while (pawns) {
    int from = bb_pop_lsb(&pawns);
    int to = from + up;
    if (to >= 0 && to < 64 && !(occ & (1ull << to))) {
      add_pawn_move(ml, from, to, promo_rank);
      if (RANK_OF(from) == start_rank) {
        int to2 = from + up * 2;
        if (!(occ & (1ull << to2))) add_move(ml, MOVE_FLAG(from, to2, MF_DOUBLE));
      }
    }
    Bitboard targets = g_pawn_att[us][from] & enemies;
    while (targets) {
      int t = bb_pop_lsb(&targets);
      add_pawn_move(ml, from, t, promo_rank);
    }
    if (p->ep >= 0) {
      Bitboard epbb = 1ull << p->ep;
      if (g_pawn_att[us][from] & epbb) add_move(ml, MOVE_FLAG(from, p->ep, MF_EP));
    }
  }
}

static void gen_pieces(const Position *p, MoveList *ml) {
  int us = p->side;
  Bitboard occ = p->all;
  Bitboard own = p->occ[us];

  Bitboard knights = p->pieces[MAKE_PIECE(us, KNIGHT)];
  while (knights) {
    int from = bb_pop_lsb(&knights);
    Bitboard att = g_knight_att[from] & ~own;
    while (att) add_move(ml, MOVE(from, bb_pop_lsb(&att)));
  }
  Bitboard bishops = p->pieces[MAKE_PIECE(us, BISHOP)];
  while (bishops) {
    int from = bb_pop_lsb(&bishops);
    Bitboard att = bb_bishop_att(from, occ) & ~own;
    while (att) add_move(ml, MOVE(from, bb_pop_lsb(&att)));
  }
  Bitboard rooks = p->pieces[MAKE_PIECE(us, ROOK)];
  while (rooks) {
    int from = bb_pop_lsb(&rooks);
    Bitboard att = bb_rook_att(from, occ) & ~own;
    while (att) add_move(ml, MOVE(from, bb_pop_lsb(&att)));
  }
  Bitboard queens = p->pieces[MAKE_PIECE(us, QUEEN)];
  while (queens) {
    int from = bb_pop_lsb(&queens);
    Bitboard att = bb_queen_att(from, occ) & ~own;
    while (att) add_move(ml, MOVE(from, bb_pop_lsb(&att)));
  }
  int kfrom = king_sq(p, us);
  Bitboard att = g_king_att[kfrom] & ~own;
  while (att) add_move(ml, MOVE(kfrom, bb_pop_lsb(&att)));

  /* castling: king takes own rook square; legality of check-through handled here */
  if (us == WHITE) {
    if ((p->castling & CR_WK) && p->board[SQ_F1] == 0 && p->board[SQ_G1] == 0 &&
        p->board[SQ_E1] == WK && p->board[SQ_H1] == WR &&
        !is_square_attacked(p, SQ_E1, BLACK) && !is_square_attacked(p, SQ_F1, BLACK) &&
        !is_square_attacked(p, SQ_G1, BLACK))
      add_move(ml, MOVE_FLAG(SQ_E1, SQ_H1, MF_CASTLE));
    if ((p->castling & CR_WQ) && p->board[SQ_D1] == 0 && p->board[SQ_C1] == 0 && p->board[SQ_B1] == 0 &&
        p->board[SQ_E1] == WK && p->board[SQ_A1] == WR &&
        !is_square_attacked(p, SQ_E1, BLACK) && !is_square_attacked(p, SQ_D1, BLACK) &&
        !is_square_attacked(p, SQ_C1, BLACK))
      add_move(ml, MOVE_FLAG(SQ_E1, SQ_A1, MF_CASTLE));
  } else {
    if ((p->castling & CR_BK) && p->board[62] == 0 && p->board[61] == 0 &&
        p->board[60] == BK && p->board[63] == BR &&
        !is_square_attacked(p, 60, WHITE) && !is_square_attacked(p, 61, WHITE) &&
        !is_square_attacked(p, 62, WHITE))
      add_move(ml, MOVE_FLAG(60, 63, MF_CASTLE));
    if ((p->castling & CR_BQ) && p->board[59] == 0 && p->board[58] == 0 && p->board[57] == 0 &&
        p->board[60] == BK && p->board[56] == BR &&
        !is_square_attacked(p, 60, WHITE) && !is_square_attacked(p, 59, WHITE) &&
        !is_square_attacked(p, 58, WHITE))
      add_move(ml, MOVE_FLAG(60, 56, MF_CASTLE));
  }
}

void gen_moves(const Position *p, MoveList *ml) {
  ml->count = 0;
  gen_pawns(p, ml);
  gen_pieces(p, ml);
}

void gen_tactical(const Position *p, MoveList *ml) {
  ml->count = 0;
  int us = p->side;
  Bitboard enemies = p->occ[us ^ 1];
  Bitboard pawns = p->pieces[MAKE_PIECE(us, PAWN)];
  int up = us == WHITE ? 8 : -8;
  int promo_rank = us == WHITE ? 7 : 0;
  while (pawns) {
    int from = bb_pop_lsb(&pawns);
    int to = from + up;
    if (to >= 0 && to < 64 && !(p->all & (1ull << to)) && RANK_OF(to) == promo_rank)
      add_pawn_move(ml, from, to, promo_rank);
    Bitboard targets = g_pawn_att[us][from] & enemies;
    while (targets) {
      int t = bb_pop_lsb(&targets);
      add_pawn_move(ml, from, t, promo_rank);
    }
    if (p->ep >= 0 && (g_pawn_att[us][from] & (1ull << p->ep)))
      add_move(ml, MOVE_FLAG(from, p->ep, MF_EP));
  }
  for (int t = KNIGHT; t <= QUEEN; t++) {
    Bitboard bits = p->pieces[MAKE_PIECE(us, t)];
    while (bits) {
      int from = bb_pop_lsb(&bits);
      Bitboard att;
      if (t == KNIGHT) att = g_knight_att[from];
      else if (t == BISHOP) att = bb_bishop_att(from, p->all);
      else if (t == ROOK) att = bb_rook_att(from, p->all);
      else att = bb_queen_att(from, p->all);
      att &= enemies;
      while (att) add_move(ml, MOVE(from, bb_pop_lsb(&att)));
    }
  }
  int kfrom = king_sq(p, us);
  Bitboard targets = g_king_att[kfrom] & enemies;
  while (targets) add_move(ml, MOVE(kfrom, bb_pop_lsb(&targets)));
}

const char *move_to_uci(Move m, char *buf) {
  int from = FROM(m), to = TO(m);
  if (IS_CASTLE(m)) {
    int kfrom = from;
    int kside = FILE_OF(to) > FILE_OF(from);
    to = kfrom + (kside ? 2 : -2);
  }
  buf[0] = (char)('a' + FILE_OF(from));
  buf[1] = (char)('1' + RANK_OF(from));
  buf[2] = (char)('a' + FILE_OF(to));
  buf[3] = (char)('1' + RANK_OF(to));
  if (IS_PROMO(m)) {
    static const char pc[6] = {0, 0, 'n', 'b', 'r', 'q'};
    buf[4] = pc[PROMO(m)];
    buf[5] = 0;
  } else {
    buf[4] = 0;
  }
  return buf;
}

Move uci_to_move(const Position *p, const char *str) {
  if (!str || evi_strlen(str) < 4) return MOVE_NONE;
  int f1 = str[0] - 'a', r1 = str[1] - '1';
  int f2 = str[2] - 'a', r2 = str[3] - '1';
  if (f1 < 0 || f1 > 7 || r1 < 0 || r1 > 7 || f2 < 0 || f2 > 7 || r2 < 0 || r2 > 7) return MOVE_NONE;
  int from = SQUARE(f1, r1), to = SQUARE(f2, r2);
  int promo = 0;
  if (str[4]) {
    switch (str[4]) {
      case 'q': case 'Q': promo = QUEEN; break;
      case 'r': case 'R': promo = ROOK; break;
      case 'b': case 'B': promo = BISHOP; break;
      case 'n': case 'N': promo = KNIGHT; break;
    }
  }
  MoveList ml;
  gen_moves(p, &ml);
  for (int i = 0; i < ml.count; i++) {
    Move m = ml.moves[i];
    if (IS_CASTLE(m)) {
      int kside = FILE_OF(TO(m)) > FILE_OF(FROM(m));
      int kt = FROM(m) + (kside ? 2 : -2);
      if (FROM(m) == from && kt == to) return m;
    } else if (FROM(m) == from && TO(m) == to) {
      if (IS_PROMO(m)) { if (PROMO(m) == promo) return m; }
      else if (!promo) return m;
    }
  }
  return MOVE_NONE;
}
