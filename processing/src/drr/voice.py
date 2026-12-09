"""第 2 層：用聲紋判斷自由辯論此刻是哪一方（需要 voice 套件群組：uv sync --group voice）。

1. 從每位辯士單獨發言的環節（申論、小結、結辯）取聲音樣本，算聲紋。
2. 自由辯論切成短窗，每窗比對最像的正方辯士與最像的反方辯士。
3. 雙方輪流發言：用兩個狀態的 Viterbi 平滑，換邊要付代價。
結果寫進 timeline.json 自由辯論的 turns，依據記為「聲音」。
"""

from __future__ import annotations

from pathlib import Path

import numpy as np

from .convert import ASR_WAV
from .package import Package, read_json, write_json

SR = 16000
WIN, HOP = 2.0, 0.5  # 短窗長度與間隔（秒）
SAMPLE_SECONDS = 60.0  # 每段單獨發言取多少秒當樣本
SAMPLE_SKIP = 10.0  # 跳過開頭幾秒（可能還有招呼、主席的話）
SWITCH_COST = 4.0  # Viterbi 換邊的代價
MODEL = "speechbrain/spkrec-ecapa-voxceleb"


class Embedder:
    def __init__(self) -> None:
        import torch
        from speechbrain.inference.speaker import EncoderClassifier

        self.torch = torch
        self.model = EncoderClassifier.from_hparams(
            source=MODEL, savedir=str(Path.home() / ".cache" / "drr" / "spkrec-ecapa-voxceleb"),
        )

    def __call__(self, wav: np.ndarray) -> np.ndarray:
        with self.torch.no_grad():
            x = self.torch.from_numpy(wav).float().unsqueeze(0)
            e = self.model.encode_batch(x).squeeze().cpu().numpy()
        return e / (np.linalg.norm(e) + 1e-9)


def _windows(emb: Embedder, wav: np.ndarray, start: float, end: float, segments: list[dict]):
    out = []
    t = start
    while t + WIN <= end:
        mid = t + WIN / 2
        if any(s["start"] <= mid <= s["end"] for s in segments):
            out.append((mid, emb(wav[int(t * SR):int((t + WIN) * SR)])))
        t += HOP
    return out


def viterbi(scores: np.ndarray, switch_cost: float = SWITCH_COST) -> list[int]:
    """scores：每窗兩個狀態的分數。回傳總分最高、換邊代價已扣的狀態序列。"""
    n = len(scores)
    if n == 0:
        return []
    dp = np.zeros((n, 2))
    back = np.zeros((n, 2), dtype=int)
    dp[0] = scores[0]
    for i in range(1, n):
        for s in range(2):
            stay, switch = dp[i - 1, s], dp[i - 1, 1 - s] - switch_cost
            back[i, s] = s if stay >= switch else 1 - s
            dp[i, s] = max(stay, switch) + scores[i, s]
    path = [int(np.argmax(dp[-1]))]
    for i in range(n - 1, 0, -1):
        path.append(int(back[i, path[-1]]))
    return path[::-1]


def free_debate_turns(pkg: Package) -> int:
    import soundfile as sf

    tl = read_json(pkg.root / "timeline.json")
    segs = read_json(pkg.root / "transcript.json")["segments"]
    wav, sr = sf.read(pkg.work / ASR_WAV, dtype="float32")
    if sr != SR:
        raise ValueError(f"{ASR_WAV} 應為 {SR} Hz")
    emb = Embedder()

    samples: dict[tuple[str, int], list[np.ndarray]] = {}
    for st in tl["stages"]:
        if st["type"] != "speech" or not st["speakers"]:
            continue
        sp = st["speakers"][0]
        a = st["start"] + SAMPLE_SKIP
        b = min(st["end"], a + SAMPLE_SECONDS)
        samples.setdefault((sp["side"], sp["position"]), []).extend(
            e for _, e in _windows(emb, wav, a, b, segs))
    cents = {}
    for k, v in samples.items():
        if v:
            m = np.mean(v, axis=0)
            cents[k] = m / np.linalg.norm(m)
    sides = ("pro", "con")
    if not all(any(k[0] == s for k in cents) for s in sides):
        raise ValueError("缺少某一方的聲音樣本，無法判斷自由辯論")

    changed = 0
    for st in tl["stages"]:
        if st["type"] != "free":
            continue
        ws = _windows(emb, wav, st["start"], st["end"], segs)
        if not ws:
            continue
        scores = np.array([[max(float(e @ c) for k, c in cents.items() if k[0] == s) for s in sides]
                           for _, e in ws]) * 10
        path = viterbi(scores)
        turns = []
        for (t, _), p in zip(ws, path):
            if not turns or turns[-1]["side"] != sides[p]:
                turns.append({"start": round(max(st["start"], t - WIN / 2), 2), "side": sides[p],
                              "basis": "voice"})
        # 人工標記優先：已有人工標的就不覆蓋
        if any(x.get("basis") == "manual" for x in st.get("turns", [])):
            continue
        st["turns"] = turns
        changed += 1
    write_json(pkg.root / "timeline.json", tl)
    return changed
