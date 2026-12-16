/* wasm platform: no libc, no files, no threads. JS owns weights + clock.
 * Exports a tiny C ABI the worker loader pumps UCI lines through. */
#include "engine.h"
#include "nnue.h"
#include "util.h"

volatile int evi_stop_flag = 0;

/* imported from the JS loader */
__attribute__((import_module("env"), import_name("evi_js_now_ms")))
extern uint32_t evi_js_now_ms(void);
__attribute__((import_module("env"), import_name("evi_js_emit")))
extern void evi_js_emit(const char *line);

uint64_t evi_now_ms(void) { return (uint64_t)evi_js_now_ms(); }

/* bump allocator: one arena, never freed. wasm instance lifetime == engine
 * lifetime, so this is the whole memory story. */
extern unsigned char __heap_base;
static uintptr_t g_heap = 0;

void *evi_alloc(size_t n) {
  if (!g_heap) g_heap = (uintptr_t)&__heap_base;
  uintptr_t base = (g_heap + 15u) & ~(uintptr_t)15u;
  uintptr_t end = base + n;
  uint32_t mem_bytes = (uint32_t)__builtin_wasm_memory_size(0) * 65536u;
  if (end > mem_bytes) {
    uint32_t need = (uint32_t)((end - mem_bytes + 65535u) / 65536u);
    if (__builtin_wasm_memory_grow(0, need) == (int32_t)-1) return 0;
  }
  g_heap = end;
  return (void *)base;
}
void *malloc(size_t n) { return evi_alloc(n); }
void free(void *p) { (void)p; }

static char g_lines[128][256];
static int g_line_head = 0, g_line_tail = 0;

void evi_emit(const char *line) { evi_js_emit(line); }

int evi_load_weights_mem(const void *data, int len) { return evi_nnue_load(data, len); }
int evi_load_weights_file(const char *path) { (void)path; return -1; }

void evi_platform_preinit(void) {}

EVI_API int evi_init(const void *data, int len) {
  int rc = 0;
  if (data && len > 0) rc = evi_load_weights_mem(data, len);
  engine_init();
  return rc;
}
EVI_API void evi_uci_command(char *line) { engine_handle_line(line); }
EVI_API const char *evi_next_line(void) {
  if (g_line_head == g_line_tail) return 0;
  static char out[256];
  const char *src = g_lines[g_line_tail];
  int n = 0;
  while (src[n]) { out[n] = src[n]; n++; }
  out[n] = 0;
  g_line_tail = (g_line_tail + 1) & 127;
  return out;
}
EVI_API void evi_set_stop(int v) { evi_stop_flag = v; }
