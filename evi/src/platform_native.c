/* native platform, no C runtime, no SDK headers: Win32 only.
 * Keeps the executable self-contained and links in about a second with
 * zig cc -nostdlib -lkernel32. UCI stdin is read by a reader thread so
 * "stop" lands while the search is running. */
#ifndef EVI_WASM

#include "engine.h"
#include "nnue.h"
#include "util.h"

typedef void *HANDLE;
typedef unsigned long DWORD;
typedef long LONG;
typedef int BOOL;
typedef long long LONGLONG;
typedef unsigned int UINT;
typedef union { LONGLONG QuadPart; } LARGE_INTEGER;

#define WINAPI __stdcall
#define DLL __declspec(dllimport)
#define INVALID_HANDLE_VALUE ((HANDLE)(LONGLONG)-1)
#define STD_INPUT_HANDLE ((DWORD)-10)
#define STD_OUTPUT_HANDLE ((DWORD)-11)
#define FILE_TYPE_CHAR 2
#define GENERIC_READ 0x80000000u
#define FILE_SHARE_READ 1
#define OPEN_EXISTING 3

DLL void *WINAPI GetProcessHeap(void);
DLL void *WINAPI HeapAlloc(void *heap, DWORD flags, size_t bytes);
DLL BOOL WINAPI HeapFree(void *heap, DWORD flags, void *mem);
DLL HANDLE WINAPI GetStdHandle(DWORD which);
DLL BOOL WINAPI WriteFile(HANDLE h, const void *buf, DWORD n, DWORD *wrote, void *ov);
DLL BOOL WINAPI ReadFile(HANDLE h, void *buf, DWORD n, DWORD *got, void *ov);
DLL BOOL WINAPI ReadConsoleA(HANDLE h, void *buf, DWORD n, DWORD *got, void *in);
DLL unsigned long long WINAPI GetTickCount64(void);
DLL void WINAPI Sleep(DWORD ms);
DLL HANDLE WINAPI CreateThread(void *attr, size_t stack, DWORD (WINAPI *fn)(void *), void *arg, DWORD flags, DWORD *id);
DLL BOOL WINAPI CloseHandle(HANDLE h);
DLL HANDLE WINAPI CreateFileA(const char *name, DWORD access, DWORD share, void *sec, DWORD disp, DWORD flags, HANDLE tmpl);
DLL BOOL WINAPI GetFileSizeEx(HANDLE h, LARGE_INTEGER *size);
DLL DWORD WINAPI GetFileType(HANDLE h);

volatile int evi_stop_flag = 0;

void evi_platform_preinit(void) {}

void *malloc(size_t n) { return HeapAlloc(GetProcessHeap(), 0, n); }
void free(void *p) { if (p) HeapFree(GetProcessHeap(), 0, p); }

static HANDLE g_out;
void evi_emit(const char *line) {
  DWORD wrote = 0;
  DWORD n = (DWORD)evi_strlen(line);
  WriteFile(g_out, line, n, &wrote, 0);
  WriteFile(g_out, "\n", 1, &wrote, 0);
}

uint64_t evi_now_ms(void) { return (uint64_t)GetTickCount64(); }

#define QLINES 64
#define QCAP 4096
static char g_q[QLINES][QCAP];
static volatile LONG g_qhead = 0, g_qtail = 0;
static volatile LONG g_quit = 0;

static int q_push(const char *line) {
  LONG next = (g_qhead + 1) % QLINES;
  if (next == g_qtail) return 0;
  int n = 0;
  while (line[n] && n < QCAP - 1) { g_q[g_qhead][n] = line[n]; n++; }
  g_q[g_qhead][n] = 0;
  g_qhead = next;
  return 1;
}

int evi_read_line(char *buf, int cap) {
  for (;;) {
    if (g_qtail != g_qhead) {
      const char *src = g_q[g_qtail];
      int n = 0;
      while (src[n] && n < cap - 1) { buf[n] = src[n]; n++; }
      buf[n] = 0;
      g_qtail = (g_qtail + 1) % QLINES;
      return 1;
    }
    if (g_quit) return 0;
    Sleep(1);
  }
}

static DWORD WINAPI reader_thread(void *unused) {
  (void)unused;
  HANDLE in = GetStdHandle(STD_INPUT_HANDLE);
  DWORD type = GetFileType(in);
  char line[QCAP];
  int n = 0;
  for (;;) {
    char c = 0;
    DWORD got = 0;
    BOOL ok;
    if (type == FILE_TYPE_CHAR) {
      DWORD rd = 0;
      ok = ReadConsoleA(in, &c, 1, &rd, 0);
      got = rd;
    } else {
      ok = ReadFile(in, &c, 1, &got, 0);
    }
    if (!ok || got == 0) { g_quit = 1; return 0; }
    if (c == '\r') continue;
    if (c == '\n') {
      line[n] = 0;
      if (evi_strcmp(line, "stop") == 0) evi_stop_flag = 1;
      else if (evi_strcmp(line, "quit") == 0) { evi_stop_flag = 1; g_quit = 1; return 0; }
      else q_push(line);
      n = 0;
    } else if (n < QCAP - 1) line[n++] = c;
  }
}

int evi_load_weights_mem(const void *data, int len) { return evi_nnue_load(data, len); }

int evi_load_weights_file(const char *path) {
  HANDLE h = CreateFileA(path, GENERIC_READ, FILE_SHARE_READ, 0, OPEN_EXISTING, 0, 0);  if (h == INVALID_HANDLE_VALUE) return -1;
  LARGE_INTEGER size;
  if (!GetFileSizeEx(h, &size) || size.QuadPart <= 0 || size.QuadPart > (LONGLONG)(512ll << 20)) {
    CloseHandle(h);
    return -1;
  }
  void *buf = malloc((size_t)size.QuadPart);
  if (!buf) { CloseHandle(h); return -1; }
  DWORD got = 0;
  BOOL ok = ReadFile(h, buf, (DWORD)size.QuadPart, &got, 0);
  CloseHandle(h);
  if (!ok || got != (DWORD)size.QuadPart) { free(buf); return -1; }
  int rc = evi_load_weights_mem(buf, (int)got);
  free(buf);
  return rc;
}

int mainCRTStartup(void) {
  g_out = GetStdHandle(STD_OUTPUT_HANDLE);
  evi_platform_preinit();
  engine_init();
  HANDLE th = CreateThread(0, 0, reader_thread, 0, 0, 0);
  if (th) CloseHandle(th);

  char line[QCAP];
  while (evi_read_line(line, sizeof line)) {
    engine_handle_line(line);
  }
  return 0;
}

#endif /* !EVI_WASM */
