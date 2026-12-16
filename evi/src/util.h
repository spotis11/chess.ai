/* small string / memory helpers, kept libc-free for the wasm build */
#ifndef EVI_UTIL_H
#define EVI_UTIL_H

#include "types.h"

/* the platforms provide these; no C runtime headers are used */
void *malloc(size_t n);
void free(void *p);

void *evi_memset(void *dst, int c, size_t n);
void *evi_memcpy(void *dst, const void *src, size_t n);
void *evi_memmove(void *dst, const void *src, size_t n);
int evi_strlen(const char *s);
int evi_strcmp(const char *a, const char *b);
int evi_strncmp(const char *a, const char *b, int n);
int evi_atoi(const char *s);
int64_t evi_atoll(const char *s);
/* writes into buf, returns length, never overflows cap */
int evi_format_i64(char *buf, int cap, int64_t v);
int evi_format_u64(char *buf, int cap, uint64_t v);

/* line output abstraction: native prints immediately, wasm hands to JS */
void evi_emit(const char *line);

/* native stdin line; wasm does not use it */
int evi_read_line(char *buf, int cap);

/* one-time platform init before the engine wakes up */
void evi_platform_preinit(void);

/* monotonic milliseconds */
uint64_t evi_now_ms(void);

/* weights loading. native opens the path; wasm gets bytes from JS. */
int evi_load_weights_file(const char *path);
int evi_load_weights_mem(const void *data, int len);
/* stop flag shared with the search */
extern volatile int evi_stop_flag;

#endif
