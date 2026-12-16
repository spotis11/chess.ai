#ifndef EVI_ENGINE_H
#define EVI_ENGINE_H

#include "board.h"

void engine_init(void);
void engine_handle_line(char *line);
void engine_set_weights_path(const char *path);
extern char g_weights_path[512];

#endif
