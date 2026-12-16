#ifndef EVI_SEARCH_H
#define EVI_SEARCH_H

#include "board.h"

typedef struct {
  int depth;
  int movetime;
  int wtime;
  int btime;
  int winc;
  int binc;
  int movestogo;
  int nodes;
  int infinite;
  int mate;
  int perft;
  int multi_pv;
} GoParams;

typedef struct {
  uint64_t nodes;
  uint64_t start_ms;
  uint64_t soft_ms;
  uint64_t hard_ms;
  int stopped;
  int depth;
  int seldepth;
  Move best;
  Move pv[64];
  int pv_len;
} SearchInfo;

extern SearchInfo g_search;

void search_init(void);
void search_set_options(int limit_strength, int uci_elo, int skill, int show_wdl);
void search_go(const Position *p, const GoParams *go);
void search_set_hash(int mb);
void search_clear(void);
void search_stop(void);
int perft(Position *p, int depth);

#endif
