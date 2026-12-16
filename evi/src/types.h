/* Evi M1 - shared types and board constants.
 * Independent implementation. No Stockfish source code is used. */
#ifndef EVI_TYPES_H
#define EVI_TYPES_H

#include <stdint.h>
#include <stdbool.h>
#include <stddef.h>

#ifdef EVI_WASM
#define EVI_API __attribute__((visibility("default")))
#else
#define EVI_API
#endif

typedef uint64_t Bitboard;
typedef uint32_t Move;
typedef int32_t Score;

enum { WHITE = 0, BLACK = 1 };

/* piece codes: 0 empty, 1..6 white P N B R Q K, 9..14 black */
enum {
  EMPTY = 0,
  WP = 1, WN = 2, WB = 3, WR = 4, WQ = 5, WK = 6,
  BP = 9, BN = 10, BB = 11, BR = 12, BQ = 13, BK = 14
};

#define PIECE_TYPE(p) ((p) & 7)
#define PIECE_COLOR(p) ((p) >> 3) /* 0 white, 1 black */
#define MAKE_PIECE(c, t) ((uint8_t)((t) | ((c) << 3)))

enum { PAWN = 1, KNIGHT = 2, BISHOP = 3, ROOK = 4, QUEEN = 5, KING = 6 };

/* castling rights bits */
enum { CR_WK = 1, CR_WQ = 2, CR_BK = 4, CR_BQ = 8 };

/* move flags in bits 12..15 */
enum {
  MF_NONE = 0,
  MF_PROMO_N = 1,
  MF_PROMO_B = 2,
  MF_PROMO_R = 3,
  MF_PROMO_Q = 4,
  MF_EP = 5,
  MF_CASTLE = 6,
  MF_DOUBLE = 7
};

#define MOVE(f, t) ((Move)(((f) & 63) | (((t) & 63) << 6)))
#define MOVE_PROMO(f, t, pr) ((Move)(MOVE(f, t) | (((pr) - KNIGHT + 1) << 12)))
#define MOVE_FLAG(f, t, fl) ((Move)(MOVE(f, t) | ((fl) << 12)))
#define FROM(m) ((int)((m) & 63))
#define TO(m) ((int)(((m) >> 6) & 63))
#define PROMO(m) ((int)((((m) >> 12) - 1) + KNIGHT))
#define FLAG(m) ((int)((m) >> 12))
#define IS_PROMO(m) ((int)((m) >> 12) >= MF_PROMO_N && (int)((m) >> 12) <= MF_PROMO_Q)
#define IS_CASTLE(m) (((m) >> 12) == MF_CASTLE)
#define IS_EP(m) (((m) >> 12) == MF_EP)
#define IS_DOUBLE(m) (((m) >> 12) == MF_DOUBLE)
#define MOVE_NONE 0

enum { SQ_A1 = 0, SQ_B1 = 1, SQ_C1 = 2, SQ_D1 = 3, SQ_E1 = 4, SQ_F1 = 5, SQ_G1 = 6, SQ_H1 = 7, SQ_A8 = 56, SQ_H8 = 63 };
#define FILE_OF(s) ((s) & 7)
#define RANK_OF(s) ((s) >> 3)
#define SQUARE(f, r) ((int)((f) + ((r) << 3)))
#define FLIP(s) ((s) ^ 56)

#define INF 32000
#define MATE 31000
#define MATE_IN_MAX (MATE - 256)
#define SCORE_DRAW 0

static inline int sign_of(int x) { return (x > 0) - (x < 0); }
static inline int max_i(int a, int b) { return a > b ? a : b; }
static inline int min_i(int a, int b) { return a < b ? a : b; }
static inline int clamp_i(int v, int lo, int hi) { return v < lo ? lo : (v > hi ? hi : v); }

#endif
