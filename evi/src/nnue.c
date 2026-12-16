#include "nnue.h"
#include "util.h"

NnueNet g_net;

static int16_t *feat_row(int bucket, int slot) {
  return g_net.w_feat + ((size_t)bucket * NNUE_FEATURES + slot) * (size_t)g_net.h;
}

void nnue_init_buckets(void) {
  for (int sq = 0; sq < 64; sq++) {
    int f = FILE_OF(sq) >> 1;
    int r = RANK_OF(sq) >> 1;
    g_net.bucket_of[sq] = (uint8_t)(r * 4 + f);
  }
}

static inline int feature_slot(int perspective, int piece, int sq) {
  int pcolor = PIECE_COLOR(piece);
  int rel = sq;
  if (perspective == BLACK) rel ^= 56;
  int relpc = pcolor ^ perspective;
  return (relpc * 6 + (PIECE_TYPE(piece) - 1)) * 64 + rel;
}

static inline int feature_bucket(int perspective, int king_sq_abs) {
  int rel = perspective == BLACK ? (king_sq_abs ^ 56) : king_sq_abs;
  return g_net.bucket_of[rel];
}

static void acc_add(int32_t *acc, int perspective, int piece, int sq, int sign) {
  int ksq = 0;
  /* king square is filled by caller through the position-level wrappers */
  (void)ksq;
  (void)acc; (void)perspective; (void)piece; (void)sq; (void)sign;
}

/* the real update needs the king square of the perspective; done in the
 * position-level functions below. */

static void apply_piece(Position *p, int perspective, int piece, int sq, int sign) {
  int ksq = king_sq(p, perspective);
  int bucket = feature_bucket(perspective, ksq);
  int slot = feature_slot(perspective, piece, sq);
  const int16_t *row = feat_row(bucket, slot);
  int32_t *acc = p->acc[perspective];
  int h = g_net.h;
  if (sign > 0) for (int i = 0; i < h; i++) acc[i] += row[i];
  else for (int i = 0; i < h; i++) acc[i] -= row[i];
}

void nnue_refresh_position(Position *p) {
  if (!g_net.loaded) return;
  int h = g_net.h;
  for (int i = 0; i < h; i++) {
    p->acc[0][i] = g_net.b_feat[i];
    p->acc[1][i] = g_net.b_feat[i];
  }
  for (int sq = 0; sq < 64; sq++) {
    int piece = p->board[sq];
    if (!piece) continue;
    apply_piece(p, WHITE, piece, sq, 1);
    apply_piece(p, BLACK, piece, sq, 1);
  }
}

void nnue_after_make(Position *p, Move m, const Undo *u) {
  if (!g_net.loaded) return;
  if (u->king_moved) { nnue_refresh_position(p); return; }
  int from = FROM(m), to = TO(m);
  int placed = IS_PROMO(m) ? MAKE_PIECE(p->side ^ 1, PROMO(m)) : p->board[to];
  int moved = IS_PROMO(m) ? MAKE_PIECE(p->side ^ 1, PAWN) : placed;
  for (int persp = 0; persp < 2; persp++) {
    apply_piece(p, persp, moved, from, -1);
    apply_piece(p, persp, placed, to, 1);
    if (u->captured) apply_piece(p, persp, u->captured, u->captured_sq, -1);
  }
}

void nnue_before_unmake(Position *p, Move m, const Undo *u) {
  if (!g_net.loaded) return;
  if (u->king_moved) return; /* board.c refreshes after the restore */
  int from = FROM(m), to = TO(m);
  int placed = IS_PROMO(m) ? MAKE_PIECE(p->side, PROMO(m)) : p->board[to];
  int pre = IS_PROMO(m) ? MAKE_PIECE(p->side, PAWN) : placed;
  for (int persp = 0; persp < 2; persp++) {
    apply_piece(p, persp, placed, to, -1);
    apply_piece(p, persp, pre, from, 1);
    if (u->captured) apply_piece(p, persp, u->captured, u->captured_sq, 1);
  }
}

int nnue_eval(const Position *p) {
  int h = g_net.h;
  const int16_t *wo = g_net.w_out;
  int64_t sum = g_net.b_out;
  const int32_t *a0 = p->acc[WHITE];
  const int32_t *a1 = p->acc[BLACK];
  for (int i = 0; i < h; i++) {
    int32_t x = a0[i];
    int32_t y = a1[i];
    if (x < 0) x = 0;
    if (y < 0) y = 0;
    sum += (int64_t)x * wo[i];
    sum += (int64_t)y * wo[h + i];
  }
  int64_t cp = sum * 100 / (int64_t)g_net.scale;
  if (cp > 20000) cp = 20000;
  if (cp < -20000) cp = -20000;
  return (int)cp;
}

int evi_nnue_load(const void *data, int len) {
  const uint8_t *buf = (const uint8_t *)data;
  if (len < 40) return -1;
  if (buf[0] != 'E' || buf[1] != 'V' || buf[2] != 'I' || buf[3] != 'N') return -1;
  uint32_t version = (uint32_t)buf[4] | ((uint32_t)buf[5] << 8) | ((uint32_t)buf[6] << 16) | ((uint32_t)buf[7] << 24);
  if (version != 1) return -1;
  uint32_t h = (uint32_t)buf[8] | ((uint32_t)buf[9] << 8) | ((uint32_t)buf[10] << 16) | ((uint32_t)buf[11] << 24);
  uint32_t buckets = (uint32_t)buf[12] | ((uint32_t)buf[13] << 8) | ((uint32_t)buf[14] << 16) | ((uint32_t)buf[15] << 24);
  uint32_t scale = (uint32_t)buf[16] | ((uint32_t)buf[17] << 8) | ((uint32_t)buf[18] << 16) | ((uint32_t)buf[19] << 24);
  if (h == 0 || h > NNUE_MAX_H || buckets == 0 || buckets > NNUE_MAX_BUCKETS) return -2;
  size_t wf = (size_t)buckets * NNUE_FEATURES * h;
  size_t need = 20 + wf * 2 + (size_t)h * 2 + (size_t)h * 2 * 2 + 4;
  if ((size_t)len < need) return -3;
  int16_t *wf16 = (int16_t *)malloc(wf * sizeof(int16_t));
  int16_t *bf16 = (int16_t *)malloc((size_t)h * sizeof(int16_t));
  int16_t *wo16 = (int16_t *)malloc((size_t)h * 2 * sizeof(int16_t));
  if (!wf16 || !bf16 || !wo16) return -4;
  evi_memcpy(wf16, buf + 20, wf * 2);
  const uint8_t *p2 = buf + 20 + wf * 2;
  evi_memcpy(bf16, p2, (size_t)h * 2);
  p2 += (size_t)h * 2;
  evi_memcpy(wo16, p2, (size_t)h * 2 * 2);
  p2 += (size_t)h * 2 * 2;
  int32_t bo = (int32_t)p2[0] | ((int32_t)p2[1] << 8) | ((int32_t)p2[2] << 16) | ((int32_t)p2[3] << 24);

#ifndef EVI_WASM
  free(g_net.w_feat); free(g_net.b_feat); free(g_net.w_out);
#endif
  g_net.loaded = 1;
  g_net.h = (int)h;
  g_net.buckets = (int)buckets;
  g_net.scale = (int)scale;
  g_net.w_feat = wf16;
  g_net.b_feat = bf16;
  g_net.w_out = wo16;
  g_net.b_out = bo;
  nnue_init_buckets();
  return 0;
}
