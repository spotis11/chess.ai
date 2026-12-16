"""UCI match runner for Evi vs reference engines.

Examples:
  python arena.py --engine-a build/evi.exe --engine-b tools/stockfish.exe \
      --games 50 --movetime 100 --out results/m1-vs-sf.json
"""
from __future__ import annotations

import argparse
import json
import math
import os
import random
import time

import chess
import chess.engine


def elo_from_score(w, l, d):
    n = w + l + d
    if n == 0:
        return 0.0, 0.0
    score = (w + 0.5 * d) / n
    score = min(max(score, 1e-6), 1 - 1e-6)
    elo = -400.0 * math.log10(1.0 / score - 1.0)
    # 95% CI via normal approximation on the score
    se = math.sqrt(score * (1 - score) / n)
    lo = min(max(score - 1.96 * se, 1e-6), 1 - 1e-6)
    hi = min(max(score + 1.96 * se, 1e-6), 1 - 1e-6)
    elo_lo = -400.0 * math.log10(1.0 / lo - 1.0)
    elo_hi = -400.0 * math.log10(1.0 / hi - 1.0)
    return elo, (elo_hi - elo_lo) / 2


def random_opening(rng, plies=6):
    board = chess.Board()
    for _ in range(plies):
        moves = list(board.legal_moves)
        board.push(rng.choice(moves))
    return board.fen()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--engine-a", required=True)
    ap.add_argument("--engine-b", required=True)
    ap.add_argument("--name-a", default="Evi M1")
    ap.add_argument("--name-b", default="Opponent")
    ap.add_argument("--games", type=int, default=20)
    ap.add_argument("--movetime", type=int, default=100)
    ap.add_argument("--depth", type=int, default=0)
    ap.add_argument("--nodes", type=int, default=0)
    ap.add_argument("--max-plies", type=int, default=240)
    ap.add_argument("--seed", type=int, default=11)
    ap.add_argument("--out", default="")
    ap.add_argument("--a-options", default="")
    ap.add_argument("--b-options", default="")
    args = ap.parse_args()

    rng = random.Random(args.seed)
    eng_a = chess.engine.SimpleEngine.popen_uci(args.engine_a)
    eng_b = chess.engine.SimpleEngine.popen_uci(args.engine_b)
    for eng, raw in ((eng_a, args.a_options), (eng_b, args.b_options)):
        if raw:
            opts = {}
            for part in raw.split(","):
                k, _, v = part.partition("=")
                try:
                    opts[k.strip()] = int(v)
                except ValueError:
                    opts[k.strip()] = v.strip()
            eng.configure(opts)

    if args.depth:
        limit = chess.engine.Limit(depth=args.depth)
    elif args.nodes:
        limit = chess.engine.Limit(nodes=args.nodes)
    else:
        limit = chess.engine.Limit(time=args.movetime / 1000.0)

    w = l = d = 0
    games = []
    t0 = time.time()
    for g in range(args.games):
        board = chess.Board(random_opening(rng))
        a_is_white = g % 2 == 0
        while not board.is_game_over() and len(board.move_stack) < args.max_plies:
            eng = eng_a if (board.turn == chess.WHITE) == a_is_white else eng_b
            result = eng.play(board, limit)
            if result.move is None:
                break
            board.push(result.move)
        if board.is_checkmate():
            white_won = board.turn == chess.BLACK
            a_won = (white_won and a_is_white) or (not white_won and not a_is_white)
            if a_won: w += 1
            else: l += 1
            outcome = "1-0" if white_won else "0-1"
        elif board.is_game_over(claim_draw=True):
            d += 1
            outcome = "1/2-1/2"
        else:
            d += 1
            outcome = "draw(adjudicated)"
        games.append({"fen": board.fen(), "outcome": outcome, "a_white": a_is_white,
                      "moves": len(board.move_stack)})
        elo, ci = elo_from_score(w, l, d)
        print(f"[match] game {g + 1}/{args.games} {outcome} | {args.name_a} +{w} ={d} -{l} "
              f"elo {elo:+.0f} +/-{ci:.0f} ({time.time() - t0:.0f}s)", flush=True)

    eng_a.quit()
    eng_b.quit()
    elo, ci = elo_from_score(w, l, d)
    summary = {
        "engine_a": args.name_a, "engine_b": args.name_b,
        "games": args.games, "wins": w, "losses": l, "draws": d,
        "score_pct": round(100.0 * (w + 0.5 * d) / max(1, args.games), 1),
        "elo_diff": round(elo, 1), "elo_ci95": round(ci, 1),
        "limit": {"movetime": args.movetime, "depth": args.depth, "nodes": args.nodes},
        "detail": games,
    }
    print(json.dumps(summary, indent=2)[:1200])
    if args.out:
        os.makedirs(os.path.dirname(args.out) or ".", exist_ok=True)
        with open(args.out, "w") as f:
            json.dump(summary, f, indent=2)
        print(f"[match] wrote {args.out}")


if __name__ == "__main__":
    main()
