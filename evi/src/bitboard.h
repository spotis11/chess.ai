#ifndef EVI_BITBOARD_H
#define EVI_BITBOARD_H

#include "types.h"

extern Bitboard g_knight_att[64];
extern Bitboard g_king_att[64];
extern Bitboard g_pawn_att[2][64];
extern Bitboard g_between[64][64];
extern Bitboard g_line[64][64];

void bb_init(void);
Bitboard bb_bishop_att(int sq, Bitboard occ);
Bitboard bb_rook_att(int sq, Bitboard occ);
Bitboard bb_queen_att(int sq, Bitboard occ);
int bb_lsb(Bitboard b);
int bb_popcount(Bitboard b);
Bitboard bb_slider_blockers(Bitboard occ, int sq, Bitboard pinners);

static inline int bb_pop_lsb(Bitboard *b) {
  int s = bb_lsb(*b);
  *b &= *b - 1;
  return s;
}

#endif
