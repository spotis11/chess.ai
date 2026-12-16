#ifndef EVI_BOARD_H
#define EVI_BOARD_H

#include "types.h"
#include "bitboard.h"

#define MAX_H 256
#define MAX_PLY 128
#define MAX_MOVES 256

typedef struct {
  uint8_t castling;
  int8_t ep;           /* -1 or square */
  uint16_t halfmove;
  int16_t captured;    /* piece code captured (0 = none) */
  uint8_t captured_sq;
  uint8_t king_moved;  /* accumulator refresh needed */
} Undo;

typedef struct PositionTag {
  Bitboard pieces[16];   /* index by piece code, 0 unused */
  Bitboard occ[2];
  Bitboard all;
  uint8_t board[64];     /* piece codes */
  int side;              /* WHITE/BLACK */
  uint8_t castling;
  int8_t ep;
  int halfmove;
  int fullmove;
  uint64_t key;
  int32_t acc[2][MAX_H]; /* nnue accumulators, white and black perspective */
} Position;

extern uint64_t g_zobrist_piece[16][64];
extern uint64_t g_zobrist_castle[16];
extern uint64_t g_zobrist_ep[8];
extern uint64_t g_zobrist_side;

void board_init(void);
void pos_start(Position *p);
int pos_from_fen(Position *p, const char *fen);
void pos_to_fen(const Position *p, char *out, int cap);
void pos_print(const Position *p);

static inline int piece_on(const Position *p, int sq) { return p->board[sq]; }
static inline int king_sq(const Position *p, int c) {
  return bb_lsb(p->pieces[MAKE_PIECE(c, KING)]);
}
Bitboard attackers_to(const Position *p, int sq, Bitboard occ);
int is_square_attacked(const Position *p, int sq, int by);
int in_check(const Position *p);
int is_legal_after(const Position *p, Move m);

void make_move(Position *p, Move m, Undo *u);
void unmake_move(Position *p, Move m, const Undo *u);
void nnue_refresh_position(Position *p);

int see(const Position *p, Move m);
int has_nonpawn_material(const Position *p, int c);
int insufficient_material(const Position *p);
uint64_t pos_key_after(const Position *p, Move m);

#endif
