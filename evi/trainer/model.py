from __future__ import annotations

import torch
import torch.nn as nn

from features import BUCKETS, FEATURES


class EviNet(nn.Module):
    """HalfKP-style value net: shared feature transformer, two perspectives."""

    def __init__(self, h: int = 256):
        super().__init__()
        self.h = h
        self.feat = nn.Embedding(BUCKETS * FEATURES, h, padding_idx=0)
        self.bias = nn.Parameter(torch.zeros(h))
        self.out = nn.Linear(2 * h, 1)
        nn.init.normal_(self.feat.weight, std=0.05)
        with torch.no_grad():
            self.feat.weight[0].zero_()
        nn.init.zeros_(self.bias)
        nn.init.normal_(self.out.weight, std=0.02)
        nn.init.zeros_(self.out.bias)

    def forward(self, us, them):
        # row 0 is the padding row: zero vector, never trained (padding_idx),
        # matching the C accumulator which only walks real pieces.
        a = self.feat(us).sum(dim=1) + self.bias
        b = self.feat(them).sum(dim=1) + self.bias
        h = torch.relu(torch.cat([a, b], dim=1))
        return self.out(h).squeeze(1)
