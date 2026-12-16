#include "util.h"

/* compiler-emitted libc calls, aliased to the libc-free implementations */
void *memcpy(void *d, const void *s, size_t n) { return evi_memcpy(d, s, n); }
void *memset(void *d, int c, size_t n) { return evi_memset(d, c, n); }
void *memmove(void *d, const void *s, size_t n) { return evi_memmove(d, s, n); }
int strlen(const char *s) { return evi_strlen(s); }

void *evi_memset(void *dst, int c, size_t n) {
  unsigned char *p = (unsigned char *)dst;
  while (n--) *p++ = (unsigned char)c;
  return dst;
}
void *evi_memcpy(void *dst, const void *src, size_t n) {
  unsigned char *d = (unsigned char *)dst;
  const unsigned char *s = (const unsigned char *)src;
  while (n--) *d++ = *s++;
  return dst;
}
void *evi_memmove(void *dst, const void *src, size_t n) {
  unsigned char *d = (unsigned char *)dst;
  const unsigned char *s = (const unsigned char *)src;
  if (d == s || n == 0) return dst;
  if (d < s) { while (n--) *d++ = *s++; }
  else { d += n; s += n; while (n--) *--d = *--s; }
  return dst;
}
int evi_strlen(const char *s) { int n = 0; while (s[n]) n++; return n; }
int evi_strcmp(const char *a, const char *b) {
  while (*a && *a == *b) { a++; b++; }
  return (unsigned char)*a - (unsigned char)*b;
}
int evi_strncmp(const char *a, const char *b, int n) {
  while (n-- && *a && *a == *b) { a++; b++; }
  if (n < 0) return 0;
  return (unsigned char)*a - (unsigned char)*b;
}
int evi_atoi(const char *s) {
  while (*s == ' ' || *s == '\t') s++;
  int sg = 1;
  if (*s == '-') { sg = -1; s++; } else if (*s == '+') s++;
  int v = 0;
  while (*s >= '0' && *s <= '9') { v = v * 10 + (*s - '0'); s++; }
  return v * sg;
}
int64_t evi_atoll(const char *s) {
  while (*s == ' ' || *s == '\t') s++;
  int sg = 1;
  if (*s == '-') { sg = -1; s++; } else if (*s == '+') s++;
  int64_t v = 0;
  while (*s >= '0' && *s <= '9') { v = v * 10 + (*s - '0'); s++; }
  return v * sg;
}
int evi_format_i64(char *buf, int cap, int64_t v) {
  char tmp[24];
  int n = 0, i = 0;
  uint64_t u;
  if (v < 0) { u = (uint64_t)(-(v + 1)) + 1u; } else u = (uint64_t)v;
  do { tmp[n++] = (char)('0' + (u % 10)); u /= 10; } while (u && n < 24);
  if (v < 0) buf[i++] = '-';
  while (n > 0 && i < cap - 1) buf[i++] = tmp[--n];
  buf[i] = 0;
  return i;
}
int evi_format_u64(char *buf, int cap, uint64_t v) {
  char tmp[24];
  int n = 0, i = 0;
  do { tmp[n++] = (char)('0' + (v % 10)); v /= 10; } while (v && n < 24);
  while (n > 0 && i < cap - 1) buf[i++] = tmp[--n];
  buf[i] = 0;
  return i;
}
