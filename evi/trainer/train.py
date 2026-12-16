from __future__ import annotations

import argparse
import glob
import os
import struct
import time

import numpy as np
import torch
import torch.nn.functional as F

from features import encode_pair
from gen_data import read_shard
from model import EviNet

CACHE_VERSION = 4  # v4: back to 16 king buckets after the 64-bucket A/B was flat


def load_records(shard_dir, limit=0):
    fens, scores = [], []
    for path in sorted(glob.glob(os.path.join(shard_dir, "*.evi"))):
        for rec in read_shard(path):
            fens.append(rec["fen"])
            scores.append(rec["score"])
            if limit and len(fens) >= limit:
                return fens, np.asarray(scores, dtype=np.float32)
    return fens, np.asarray(scores, dtype=np.float32)


def build_features(fens, cache_path=None):
    if cache_path and os.path.exists(cache_path):
        z = np.load(cache_path)
        if int(z["version"]) == CACHE_VERSION and len(z["us"]) == len(fens):
            return z["us"], z["them"]
    n = len(fens)
    us = np.zeros((n, 32), dtype=np.int32)
    them = np.zeros((n, 32), dtype=np.int32)
    t0 = time.time()
    for i, fen in enumerate(fens):
        a, b = encode_pair(__import__("chess").Board(fen))
        us[i, : len(a)] = a
        them[i, : len(b)] = b
        if (i + 1) % 20000 == 0:
            print(f"[data] encoded {i + 1}/{n} ({time.time() - t0:.0f}s)", flush=True)
    if cache_path:
        os.makedirs(os.path.dirname(cache_path) or ".", exist_ok=True)
        np.savez(cache_path, version=np.int64(CACHE_VERSION), us=us, them=them)
    return us, them


def export_evi(net, path, scale=256):
    w = net.feat.weight.detach().cpu().numpy()  # (buckets*768, h)
    b = net.bias.detach().cpu().numpy()
    ow = net.out.weight.detach().cpu().numpy().reshape(-1)  # (2h,)
    ob = float(net.out.bias.detach().cpu().numpy().reshape(-1)[0])
    h = w.shape[1]
    buckets = w.shape[0] // 768

    def q16(x):
        return np.clip(np.round(x * scale), -32767, 32767).astype("<i2")

    wf = q16(w).reshape(-1)
    bf = q16(b)
    wo = q16(ow)
    bo = int(round(ob * 65536))
    # C loader (evi/src/nnue.c) reads a 20-byte header: magic, version, h,
    # buckets, scale; weights follow immediately. Scale 65536 = 256 (feature
    # quantization) x 256 (output quantization), so sum/65536 is in pawns.
    header = b"EVIN" + struct.pack("<IIII", 1, h, buckets, 65536)
    with open(path, "wb") as f:
        f.write(header)
        f.write(wf.tobytes())
        f.write(bf.tobytes())
        f.write(wo.tobytes())
        f.write(struct.pack("<i", bo))
    return os.path.getsize(path)


def quant_check(net, us, them, limit=4096):
    with torch.no_grad():
        ref = net(torch.from_numpy(us[:limit]).long(), torch.from_numpy(them[:limit]).long()).numpy()
    # emulate int16 path (numpy int32 accumulators, int64 dot product)
    w = np.clip(np.round(net.feat.weight.detach().numpy() * 256), -32767, 32767).astype(np.int32)
    b = np.clip(np.round(net.bias.detach().numpy() * 256), -32767, 32767).astype(np.int32)
    ow = np.clip(np.round(net.out.weight.detach().numpy().reshape(-1) * 256), -32767, 32767).astype(np.int64)
    ob = int(round(float(net.out.bias.detach().numpy().reshape(-1)[0]) * 65536))
    out = []
    for i in range(min(limit, len(us))):
        a = b.astype(np.int32)
        c = b.astype(np.int32)
        for j in us[i]:
            if j:
                a += w[j]
        for j in them[i]:
            if j:
                c += w[j]
        pre = np.concatenate([np.maximum(a, 0), np.maximum(c, 0)]).astype(np.int64)
        raw = int((pre * ow).sum()) + ob
        out.append(raw / 65536.0)
    out = np.asarray(out)
    err = np.abs(out - ref)
    return {"n": len(out), "mean_abs_err_pawns": float(err.mean()), "max_abs_err_pawns": float(err.max())}


def main():
    ap = argparse.ArgumentParser(description="Train Evi M1 value network")
    ap.add_argument("--shards", default="data/shards")
    ap.add_argument("--cache", default="data/features.npz")
    ap.add_argument("--out", default="build/evi.nnue")
    ap.add_argument("--h", type=int, default=256)
    ap.add_argument("--epochs", type=int, default=12)
    ap.add_argument("--batch", type=int, default=1024)
    ap.add_argument("--lr", type=float, default=1e-3)
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--workers", type=int, default=0)
    ap.add_argument("--seed", type=int, default=7)
    args = ap.parse_args()

    torch.manual_seed(args.seed)
    np.random.seed(args.seed)
    fens, scores = load_records(args.shards, args.limit)
    print(f"[data] {len(fens)} positions, target mean {scores.mean():.1f} cp", flush=True)
    if len(fens) < 100:
        raise SystemExit("not enough positions; run gen_data.py first")
    us, them = build_features(fens, args.cache)
    target = np.clip(scores / 100.0, -15, 15).astype(np.float32)

    n = len(fens)
    perm = np.random.permutation(n)
    val_n = max(1, n // 20)
    val_idx = perm[:val_n]
    train_idx = perm[val_n:]

    net = EviNet(args.h)
    opt = torch.optim.AdamW(net.parameters(), lr=args.lr, weight_decay=1e-5)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=args.epochs * max(1, len(train_idx) // args.batch))

    us_t = torch.from_numpy(us).long()
    them_t = torch.from_numpy(them).long()
    y = torch.from_numpy(target)

    best_val = 1e9
    for epoch in range(args.epochs):
        net.train()
        order = np.random.permutation(train_idx)
        total, seen = 0.0, 0
        t0 = time.time()
        for b in range(0, len(order), args.batch):
            idx = order[b: b + args.batch]
            xb_u = us_t[idx]
            xb_t = them_t[idx]
            yb = y[idx]
            pred = net(xb_u, xb_t)
            loss = F.smooth_l1_loss(pred, yb, beta=0.5)
            opt.zero_grad(set_to_none=True)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(net.parameters(), 5.0)
            opt.step()
            sched.step()
            total += float(loss.detach()) * len(idx)
            seen += len(idx)
        net.eval()
        with torch.no_grad():
            pv = net(us_t[val_idx], them_t[val_idx])
            val = float(F.smooth_l1_loss(pv, y[val_idx], beta=0.5))
        train_loss = total / max(1, seen)
        print(f"[train] epoch {epoch + 1}/{args.epochs} loss {train_loss:.4f} val {val:.4f} "
              f"({time.time() - t0:.0f}s)", flush=True)
        if val <= best_val:
            best_val = val
            torch.save({"state": net.state_dict(), "h": args.h}, args.out + ".pt")
    net.load_state_dict(torch.load(args.out + ".pt", map_location="cpu")["state"])
    net.eval()
    qc = quant_check(net, us, them)
    size = export_evi(net, args.out)
    print(f"[export] {args.out} {size / 1e6:.2f} MB h={args.h} buckets={w.shape[0] // 768}")
    print(f"[quant] {qc}")


if __name__ == "__main__":
    main()
