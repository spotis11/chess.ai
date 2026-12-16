#ifndef EVI_NNUE_H
#define EVI_NNUE_H

#include "board.h"

#define NNUE_MAX_H 256
#define NNUE_MAX_BUCKETS 64  /* header-declared; 16 is what the shipped nets use */
#define NNUE_FEATURES 768

typedef struct {
  int loaded;
  int h;
  int buckets;
  int scale;          /* output divisor after integer dot */
  int16_t *w_feat;    /* buckets * 768 * h */
  int16_t *b_feat;    /* h */
  int16_t *w_out;     /* 2h */
  int32_t b_out;
  uint8_t bucket_of[64];
} NnueNet;

extern NnueNet g_net;

int evi_nnue_load(const void *data, int len);
void nnue_init_buckets(void);
void nnue_refresh_position(Position *p);
void nnue_after_make(Position *p, Move m, const Undo *u);
void nnue_before_unmake(Position *p, Move m, const Undo *u);
int nnue_eval(const Position *p);

#endif
