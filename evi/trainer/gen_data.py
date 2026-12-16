"""Shard format + Stockfish labeler for Evi training data.

Record (160 bytes, little endian):
  0   128  FEN, nul padded
  128   2  score in centipawns, white POV, int16 (mate clamped to +/-2000)
  130   1  search depth
  131   1  result: 0 unknown, 1 white, 2 black, 3 draw
  132   1  side to move at record time
  133   1  reserved
  134   8  best move, ascii, nul padded
  142   2  reserved
  144   4  game ply, int32
  148  12  reserved
"""
from __future__ import annotations

import argparse
import os
import random
import struct
import subprocess
import sys
import time

import chess
import chess.engine

RECORD = struct.Struct("<128s h B B B B 8s 2x i 12x")
MAGIC = b"EVISHD01"


def read_shard(path):
    with open(path, "rb") as f:
        head = f.read(20)
        if head[:8] != MAGIC:
            raise ValueError(f"{path}: not an Evi shard")
        count, recsize = struct.unpack("<II", head[8:16])
        if recsize != RECORD.size:
            raise ValueError(f"{path}: record size {recsize}")
        for _ in range(count):
            raw = f.read(RECORD.size)
            if len(raw) < RECORD.size:
                break
            fen, score, depth, result, stm, _r, best, ply = RECORD.unpack(raw)
            yield {
                "fen": fen.split(b"\0", 1)[0].decode(),
                "score": score,
                "depth": depth,
                "result": result,
                "stm": stm,
                "best": best.split(b"\0", 1)[0].decode(),
                "ply": ply,
            }


class ShardWriter:
    def __init__(self, path):
        self.path = path
        self.f = open(path, "wb")
        self.count = 0
        self.f.write(MAGIC + struct.pack("<II", 0, RECORD.size) + b"\0" * 4)

    def add(self, fen, score, depth, result, stm, best, ply):
        score = max(-2000, min(2000, int(score)))
        fen_b = fen.encode()[:127].ljust(128, b"\0")
        best_b = (best or "").encode()[:7].ljust(8, b"\0")
        self.f.write(RECORD.pack(fen_b, score, depth & 255, result & 255, stm & 255, 0, best_b, ply))
        self.count += 1
        if self.count % 200 == 0:
            self.f.flush()

    def close(self):
        self.f.seek(8)
        self.f.write(struct.pack("<II", self.count, RECORD.size))
        self.f.close()
        return self.count


def score_white_pov(info, board):
    pov = info["score"].pov(chess.WHITE)
    cp = pov.score(mate_score=2000)
    if cp is None:
        cp = 0
    return max(-2000, min(2000, int(cp)))


def label_positions(engine, fens, depth, nodes, writer, result=0, base_ply=0, on_progress=None):
    total = 0
    for i, (fen, ply) in enumerate(fens):
        board = chess.Board(fen)
        if board.is_game_over():
            continue
        limit = chess.engine.Limit(depth=depth) if depth else chess.engine.Limit(nodes=nodes)
        try:
            info = engine.analyse(board, limit)
        except chess.engine.EngineError:
            continue
        cp = score_white_pov(info, board)
        pv = info.get("pv") or []
        best = board.san(pv[0]) if pv and pv[0] in board.legal_moves else ""
        writer.add(fen, cp, depth or int(info.get("depth", 0)), result, int(board.turn), best, base_ply + ply)
        total += 1
        if on_progress and (i + 1) % 500 == 0:
            on_progress(i + 1)
    return total


def random_walk(rng, plies):
    board = chess.Board()
    fens = []
    for ply in range(plies):
        if board.is_game_over():
            break
        moves = list(board.legal_moves)
        board.push(rng.choice(moves))
        if ply >= 4:
            fens.append((board.fen(), ply))
    return fens


def sf_selfplay(engine, rng, plies, sf_depth):
    board = chess.Board()
    fens = []
    while len(board.move_stack) < plies and not board.is_game_over():
        n = board.fullmove_number
        if n <= 6:
            moves = list(board.legal_moves)
            board.push(rng.choice(moves))
        else:
            info = engine.analyse(board, chess.engine.Limit(depth=sf_depth))
            pv = info.get("pv")
            if not pv:
                break
            board.push(pv[0])
        fens.append((board.fen(), len(board.move_stack)))
    result = 3
    if board.is_checkmate():
        result = 2 if board.result() == "0-1" else 1
    elif board.result() in ("1-0", "0-1", "1/2-1/2"):
        result = {"1-0": 1, "0-1": 2, "1/2-1/2": 3}[board.result()]
    return fens, result


def main():
    ap = argparse.ArgumentParser(description="Generate Stockfish-labelled Evi shards")
    ap.add_argument("--engine", required=True, help="path to Stockfish binary")
    ap.add_argument("--out", default="data/shards")
    ap.add_argument("--positions", type=int, default=20000)
    ap.add_argument("--depth", type=int, default=10)
    ap.add_argument("--nodes", type=int, default=0)
    ap.add_argument("--games", type=int, default=40)
    ap.add_argument("--sf-selfplay-depth", type=int, default=6)
    ap.add_argument("--max-plies", type=int, default=120)
    ap.add_argument("--seed", type=int, default=1)
    ap.add_argument("--shard-size", type=int, default=10000)
    ap.add_argument("--shard-offset", type=int, default=0,
                    help="first shard index (for chunked runs into one directory)")
    args = ap.parse_args()

    os.makedirs(args.out, exist_ok=True)
    rng = random.Random(args.seed)
    engine = chess.engine.SimpleEngine.popen_uci(args.engine)
    engine.configure({"Threads": min(8, os.cpu_count() or 1), "Hash": 512})

    target = args.positions
    made = 0
    shard_idx = args.shard_offset
    writer = None
    t0 = time.time()

    def new_writer():
        nonlocal writer, shard_idx
        if writer:
            writer.close()
        writer = ShardWriter(os.path.join(args.out, f"shard-{shard_idx:05d}.evi"))
        shard_idx += 1
        return writer

    new_writer()
    try:
        while made < target:
            batch = []
            result = 0
            mode = rng.random()
            if mode < 0.55 and args.games > 0:
                fens, result = sf_selfplay(engine, rng, args.max_plies, args.sf_selfplay_depth)
                batch.extend(fens)
            else:
                batch.extend(random_walk(rng, args.max_plies))
            batch = [(f, p) for (f, p) in batch if p >= 2][: max(1, min(len(batch), target - made))]
            if not batch:
                continue
            print(f"[gen] batch mode={mode:.2f} size={len(batch)} made={made}/{target} "
                  f"({time.time() - t0:.0f}s)", flush=True)
            got = label_positions(engine, batch, args.depth, args.nodes, writer, result=result,
                                  on_progress=lambda n: print(f"[gen] {made + n}/{target} positions, "
                                                              f"{time.time() - t0:.0f}s", flush=True))
            made += got
            print(f"[gen] labelled {got}, made={made}/{target} ({time.time() - t0:.0f}s)", flush=True)
            if writer.count >= args.shard_size:
                new_writer()
                print(f"[gen] sealed shard, {made} total", flush=True)
    finally:
        if writer:
            n = writer.close()
            print(f"[gen] last shard {n} records", flush=True)
        engine.quit()
    print(f"[gen] done: {made} positions in {time.time() - t0:.0f}s -> {args.out}")


if __name__ == "__main__":
    main()
