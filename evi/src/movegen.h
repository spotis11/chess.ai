#ifndef EVI_MOVEGEN_H
#define EVI_MOVEGEN_H

#include "board.h"

typedef struct {
  Move moves[MAX_MOVES];
  int count;
} MoveList;

void gen_moves(const Position *p, MoveList *ml);
void gen_tactical(const Position *p, MoveList *ml);
const char *move_to_uci(Move m, char *buf);
Move uci_to_move(const Position *p, const char *str);

#endif
