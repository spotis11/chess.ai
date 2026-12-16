#include "eval.h"
#include "nnue.h"

static int iabs(int x) { return x < 0 ? -x : x; }

static const int mat_value[7] = {0, 100, 320, 330, 500, 950, 0};

/* piece-square tables, white point of view, a1 = index 0 */
static int PST[7][64];
static int MOBILITY[7] = {0, 0, 4, 4, 2, 1, 0};

static void build_pst(void) {
  for (int sq = 0; sq < 64; sq++) {
    int f = FILE_OF(sq), r = RANK_OF(sq);
    int center = (7 - (iabs(f * 2 - 7) + iabs(r * 2 - 7)));
    int adv = r;
    PST[PAWN][sq] = adv * 8 - (f == 0 || f == 7) * 8 + (r == 6) * 40;
    PST[KNIGHT][sq] = center * 6 + (r == 0 || r == 7) * -12;
    PST[BISHOP][sq] = center * 4 + (r == 0 || r == 7) * -6;
    PST[ROOK][sq] = r * 2 + (r == 6) * 18;
    PST[QUEEN][sq] = center * 2;
    PST[KING][sq] = -center * 6 + (r == 0) * 24 - (r == 1) * 8;
    PST[KING][sq] = r <= 1 ? PST[KING][sq] : PST[KING][sq] / 2;
  }
}

void eval_init(void) { build_pst(); }

static int pawn_rank_bonus(int r) {
  static const int bonus[8] = {0, 4, 10, 22, 45, 90, 160, 0};
  return bonus[r];
}

int eval_hce(const Position *p) {
  int score = 0;
  int phase = 0;
  for (int sq = 0; sq < 64; sq++) {
    int piece = p->board[sq];
    if (!piece) continue;
    int c = PIECE_COLOR(piece), t = PIECE_TYPE(piece);
    int rel = c == WHITE ? sq : FLIP(sq);
    int v = mat_value[t] + PST[t][rel];
    if (t == PAWN) {
      int r = RANK_OF(rel);
      v += pawn_rank_bonus(r);
      /* passed pawn: no enemy pawn ahead on file or neighbours */
      Bitboard enemies = p->pieces[MAKE_PIECE(c ^ 1, PAWN)];
      int ahead = 0;
      for (int rr = r + 1; rr < 8; rr++) {
        for (int df = -1; df <= 1; df++) {
          int ff = FILE_OF(rel) + df;
          if (ff < 0 || ff > 7) continue;
          int s = c == WHITE ? SQUARE(ff, rr) : FLIP(SQUARE(ff, rr));
          if (enemies & (1ull << s)) ahead = 1;
        }
      }
      if (!ahead) v += 15 + r * 8;
    }
    if (t == KNIGHT || t == BISHOP || t == ROOK || t == QUEEN) {
      phase += (t == QUEEN) * 4 + (t == ROOK) * 2 + 1;
      Bitboard att;
      if (t == KNIGHT) att = g_knight_att[sq];
      else if (t == BISHOP) att = bb_bishop_att(sq, p->all);
      else if (t == ROOK) att = bb_rook_att(sq, p->all);
      else att = bb_queen_att(sq, p->all);
      v += bb_popcount(att & ~p->occ[c]) * MOBILITY[t];
    }
    score += c == WHITE ? v : -v;
  }
  if (phase > 24) phase = 24;

  /* bishop pair */
  if (bb_popcount(p->pieces[WB]) >= 2) score += 28;
  if (bb_popcount(p->pieces[BB]) >= 2) score -= 28;

  /* doubled and isolated pawns */
  for (int c = 0; c < 2; c++) {
    Bitboard pawns = p->pieces[MAKE_PIECE(c, PAWN)];
    int adj = c == WHITE ? 1 : -1;
    for (int f = 0; f < 8; f++) {
      Bitboard filebb = 0x0101010101010101ull << f;
      int n = bb_popcount(pawns & filebb);
      if (n > 1) score += adj * (n - 1) * -14;
      if (n && !(pawns & (filebb << 1)) && !(pawns & (filebb >> 1))) score += adj * -16;
    }
  }

  /* rooks on open files */
  for (int c = 0; c < 2; c++) {
    Bitboard rooks = p->pieces[MAKE_PIECE(c, ROOK)];
    while (rooks) {
      int sq = bb_pop_lsb(&rooks);
      Bitboard filebb = 0x0101010101010101ull << FILE_OF(sq);
      if (!(filebb & (p->pieces[WP] | p->pieces[BP]))) score += c == WHITE ? 22 : -22;
      else if (!(filebb & p->pieces[MAKE_PIECE(c, PAWN)])) score += c == WHITE ? 10 : -10;
    }
  }

  /* king shelter: pawns in front of the king */
  for (int c = 0; c < 2; c++) {
    int ksq = king_sq(p, c);
    int rel = c == WHITE ? ksq : FLIP(ksq);
    int shield = 0;
    Bitboard own_pawns = p->pieces[MAKE_PIECE(c, PAWN)];
    for (int df = -1; df <= 1; df++) {
      int f = FILE_OF(rel) + df;
      if (f < 0 || f > 7) continue;
      for (int r = RANK_OF(rel) + 1; r <= RANK_OF(rel) + 2 && r < 8; r++) {
        int s = c == WHITE ? SQUARE(f, r) : FLIP(SQUARE(f, r));
        if (own_pawns & (1ull << s)) { shield += 12; break; }
      }
    }
    score += c == WHITE ? shield : -shield;
  }

  score += p->side == WHITE ? 10 : -10; /* tempo */
  return p->side == WHITE ? score : -score;
}

int evaluate(const Position *p) {
  int cp;
  if (g_net.loaded) {
    cp = nnue_eval(p);
    if (p->side == BLACK) cp = -cp;
  } else cp = eval_hce(p);
  cp += p->side == WHITE ? 12 : 12; /* tempo, side-relative */
  if (insufficient_material(p)) cp = 0;
  else if (p->halfmove >= 100) cp = 0;
  return cp;
}
