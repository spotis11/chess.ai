#ifndef EVI_EVAL_H
#define EVI_EVAL_H

#include "board.h"

void eval_init(void);
int evaluate(const Position *p);
int eval_hce(const Position *p);

#endif
