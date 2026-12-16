"""Feature encoding shared by training, export and tests.

Must stay bit-for-bit identical to evi/src/nnue.c:
  bucket = (rank_of(king_rel)//2)*4 + (file_of(king_rel)//2)
  slot   = (rel_color*6 + (piece_type-1))*64 + rel_square
  index  = bucket*768 + slot
"""
from __future__ import annotations

import chess
import numpy as np

BUCKETS = 16
FEATURES = 768


def bucket_of(sq: int) -> int:
    return ((sq >> 3) >> 1) * 4 + ((sq & 7) >> 1)


def flip(sq: int) -> int:
    return sq ^ 56


def encode_board(board: chess.Board, perspective: int):
    """Return the up-to-32 feature indices for one perspective.

    perspective is 0 for white, 1 for black. python-chess colors are booleans
    (WHITE is True/1, BLACK False/0), so map explicitly - passing 0 straight
    to board.king() would ask for the black king.
    """
    king = board.king(chess.WHITE if perspective == 0 else chess.BLACK)
    if king is None:
        return [0]
    krel = king if perspective == 0 else flip(king)
    bucket = bucket_of(krel)
    idx = []
    for sq, piece in board.piece_map().items():
        pcol = 0 if piece.color == chess.WHITE else 1
        ptype = piece.piece_type  # 1..6
        relsq = sq if perspective == 0 else flip(sq)
        relpc = pcol ^ perspective
        slot = (relpc * 6 + (ptype - 1)) * 64 + relsq
        idx.append(bucket * FEATURES + slot)
    return idx


def encode_pair(board: chess.Board):
    return encode_board(board, 0), encode_board(board, 1)


def encode_batch(fens, max_feats=32):
    n = len(fens)
    us = np.zeros((n, max_feats), dtype=np.int32)
    them = np.zeros((n, max_feats), dtype=np.int32)
    for i, fen in enumerate(fens):
        board = chess.Board(fen)
        a, b = encode_pair(board)
        us[i, : len(a)] = a
        them[i, : len(b)] = b
    return us, them
