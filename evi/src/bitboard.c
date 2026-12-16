#include "bitboard.h"
#include "util.h"

Bitboard g_knight_att[64];
Bitboard g_king_att[64];
Bitboard g_pawn_att[2][64];
Bitboard g_between[64][64];
Bitboard g_line[64][64];

typedef struct {
  Bitboard mask;
  Bitboard magic;
  Bitboard *att;
  int shift;
} Magic;

static Bitboard g_bishop_table[0x1480];
static Bitboard g_rook_table[0x19000];
static Magic g_bishop_magics[64];
static Magic g_rook_magics[64];
static Bitboard g_occs[4096];

static uint64_t g_rng = 0x9e3779b97f4a7c15ull;
static uint64_t rng64(void) {
  g_rng ^= g_rng >> 12; g_rng ^= g_rng << 25; g_rng ^= g_rng >> 27;
  return g_rng * 2685821657736338717ull;
}
static uint64_t rng_sparse(void) { return rng64() & rng64() & rng64(); }

int bb_lsb(Bitboard b) {
#ifdef __GNUC__
  return __builtin_ctzll(b);
#else
  int n = 0;
  while (!(b & 1)) { b >>= 1; n++; }
  return n;
#endif
}
int bb_popcount(Bitboard b) {
#ifdef __GNUC__
  return __builtin_popcountll(b);
#else
  int n = 0;
  while (b) { b &= b - 1; n++; }
  return n;
#endif
}

static Bitboard ray_att(int sq, Bitboard occ, const int dd[4][2]) {
  Bitboard out = 0;
  int f0 = FILE_OF(sq), r0 = RANK_OF(sq);
  for (int i = 0; i < 4; i++) {
    int f = f0 + dd[i][0], r = r0 + dd[i][1];
    while (f >= 0 && f < 8 && r >= 0 && r < 8) {
      int s = SQUARE(f, r);
      out |= 1ull << s;
      if (occ & (1ull << s)) break;
      f += dd[i][0]; r += dd[i][1];
    }
  }
  return out;
}

static Bitboard bishop_mask(int sq) {
  static const int dd[4][2] = {{1,1},{1,-1},{-1,1},{-1,-1}};
  Bitboard out = 0;
  int f0 = FILE_OF(sq), r0 = RANK_OF(sq);
  for (int i = 0; i < 4; i++) {
    int f = f0 + dd[i][0], r = r0 + dd[i][1];
    while (f >= 1 && f <= 6 && r >= 1 && r <= 6) { out |= 1ull << SQUARE(f, r); f += dd[i][0]; r += dd[i][1]; }
  }
  return out;
}
static Bitboard rook_mask(int sq) {
  static const int dd[4][2] = {{1,0},{-1,0},{0,1},{0,-1}};
  Bitboard out = 0;
  int f0 = FILE_OF(sq), r0 = RANK_OF(sq);
  for (int i = 0; i < 4; i++) {
    int f = f0 + dd[i][0], r = r0 + dd[i][1];
    while (f >= 0 && f < 8 && r >= 0 && r < 8) {
      int nf = f + dd[i][0], nr = r + dd[i][1];
      if (nf < 0 || nf > 7 || nr < 0 || nr > 7) break;
      out |= 1ull << SQUARE(f, r);
      f = nf; r = nr;
    }
  }
  return out;
}

Bitboard bb_bishop_att(int sq, Bitboard occ) {
  Magic *m = &g_bishop_magics[sq];
  return m->att[((occ & m->mask) * m->magic) >> m->shift];
}
Bitboard bb_rook_att(int sq, Bitboard occ) {
  Magic *m = &g_rook_magics[sq];
  return m->att[((occ & m->mask) * m->magic) >> m->shift];
}
Bitboard bb_queen_att(int sq, Bitboard occ) {
  return bb_bishop_att(sq, occ) | bb_rook_att(sq, occ);
}

static void init_magics(Magic *magics, Bitboard *table, int is_bishop, int *offset) {
  static const int bdd[4][2] = {{1,1},{1,-1},{-1,1},{-1,-1}};
  static const int rdd[4][2] = {{1,0},{-1,0},{0,1},{0,-1}};
  for (int sq = 0; sq < 64; sq++) {
    Magic *m = &magics[sq];
    m->mask = is_bishop ? bishop_mask(sq) : rook_mask(sq);
    char ib[32];
    (void)ib;
    int bits = bb_popcount(m->mask);
    m->shift = 64 - bits;
    m->att = table + *offset;
    int size = 1 << bits;
    for (int i = 0; i < size; i++) {
      Bitboard occ = 0;
      Bitboard bb = m->mask;
      for (int j = 0; j < bits; j++) {
        int s = bb_pop_lsb(&bb);
        if (i & (1 << j)) occ |= 1ull << s;
      }
      g_occs[i] = occ;
      m->att[i] = is_bishop ? ray_att(sq, occ, bdd) : ray_att(sq, occ, rdd);
    }
    int attempts = 0;
    for (;;) {
      Bitboard magic = rng_sparse();
      attempts++;
      if ((attempts & 0xfffff) == 0) { /* keep init silent */ }
      if (bb_popcount((m->mask * magic) >> 56) < 6) continue;      static uint8_t used[4096];
      evi_memset(used, 0, sizeof used);
      int ok = 1;
      m->magic = magic;
      for (int i = 0; i < size; i++) {
        unsigned idx = (unsigned)(((g_occs[i] & m->mask) * magic) >> m->shift);
        if (used[idx]) { ok = 0; break; }
        used[idx] = 1;
        m->att[idx] = is_bishop ? ray_att(sq, g_occs[i], bdd) : ray_att(sq, g_occs[i], rdd);
      }
      if (ok) break;
    }
    *offset += size;
  }
}

static void init_leapers(void) {
  static const int nd[8][2] = {{1,2},{2,1},{-1,2},{-2,1},{1,-2},{2,-1},{-1,-2},{-2,-1}};
  static const int kd[8][2] = {{1,0},{0,1},{-1,0},{0,-1},{1,1},{1,-1},{-1,1},{-1,-1}};
  for (int sq = 0; sq < 64; sq++) {
    int f0 = FILE_OF(sq), r0 = RANK_OF(sq);
    for (int i = 0; i < 8; i++) {
      int f = f0 + nd[i][0], r = r0 + nd[i][1];
      if (f >= 0 && f < 8 && r >= 0 && r < 8) g_knight_att[sq] |= 1ull << SQUARE(f, r);
      f = f0 + kd[i][0]; r = r0 + kd[i][1];
      if (f >= 0 && f < 8 && r >= 0 && r < 8) g_king_att[sq] |= 1ull << SQUARE(f, r);
    }
    int fw = f0 - 1;
    if (fw >= 0 && r0 < 7) g_pawn_att[WHITE][sq] |= 1ull << SQUARE(fw, r0 + 1);
    fw = f0 + 1;
    if (fw < 8 && r0 < 7) g_pawn_att[WHITE][sq] |= 1ull << SQUARE(fw, r0 + 1);
    fw = f0 - 1;
    if (fw >= 0 && r0 > 0) g_pawn_att[BLACK][sq] |= 1ull << SQUARE(fw, r0 - 1);
    fw = f0 + 1;
    if (fw < 8 && r0 > 0) g_pawn_att[BLACK][sq] |= 1ull << SQUARE(fw, r0 - 1);
  }
}

static void init_lines(void) {
  for (int a = 0; a < 64; a++) for (int b = 0; b < 64; b++) {
    g_between[a][b] = 0;
    g_line[a][b] = 0;
    if (a == b) continue;
    Bitboard occ = (1ull << a) | (1ull << b);
    Bitboard ba = bb_queen_att(a, occ);
    if (ba & (1ull << b)) {
      Bitboard full = bb_queen_att(a, 0);
      int f0 = FILE_OF(a), r0 = RANK_OF(a), f1 = FILE_OF(b), r1 = RANK_OF(b);
      int df = sign_of(f1 - f0), dr = sign_of(r1 - r0);
      int f = f0 + df, r = r0 + dr;
      while (f != f1 || r != r1) {
        g_between[a][b] |= 1ull << SQUARE(f, r);
        f += df; r += dr;
      }
      g_line[a][b] = full | (1ull << a);
    }
  }
}

void bb_init(void) {
  int off_b = 0, off_r = 0;
  init_leapers();
  init_magics(g_bishop_magics, g_bishop_table, 1, &off_b);
  init_magics(g_rook_magics, g_rook_table, 0, &off_r);
  init_lines();
}

Bitboard bb_slider_blockers(Bitboard occ, int sq, Bitboard pinners) {
  Bitboard blockers = 0;
  Bitboard bq = bb_queen_att(sq, occ);
  Bitboard snipers = (bq & pinners);
  while (snipers) {
    int s = bb_pop_lsb(&snipers);
    Bitboard between = g_between[sq][s] & occ;
    if (between && !(between & (between - 1))) blockers |= between;
  }
  return blockers;
}
