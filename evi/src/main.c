/* Evi M1 native entry lives in platform_native.c (no CRT). */
#include "engine.h"
#include "util.h"

#ifndef EVI_WASM
/* nothing here: mainCRTStartup is in platform_native.c */
#endif
