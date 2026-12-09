"""找主席宣告：逐字稿轉成無聲調拼音，用賽制檔的環節標題比對。

同音誤認（申論→深論、質詢→直訓、結辯→節變、一辯→一遍）在拼音上相同，比對得到。
賽制細節來自 formats/ 的賽制檔；這裡只放辯論通用的說法（例如「立論」等於「申論」）。
"""

from __future__ import annotations

import re
from dataclasses import dataclass

from pypinyin import Style, lazy_pinyin

from .package import Package, read_json, write_json

# 環節名稱 → 口語中可能的說法（拼音比對）
KIND_WORDS: dict[str, list[str]] = {
    "申論": ["申論", "立論"],
    "質詢": ["質詢"],
    "小結": ["小結"],
    "結辯": ["結辯", "總結"],
    "自由辯論": ["自由辯論", "自由辯"],
}
SIDE_WORDS = {"pro": ["正方"], "con": ["反方"]}
POSITION_WORDS = {1: ["一辯"], 2: ["二辯"], 3: ["三辯"]}
# 主席宣告常見的提示詞，出現在附近時加分
CUE_WORDS = ["有請", "接下來", "進入", "開始", "下一個", "歡迎", "準備好"]
# 發言開頭的說法：不知道是哪個環節，但很可能是一個環節的開始。（說法, 分數）
START_CUES: list[tuple[str, float]] = [
    ("謝謝主席", 1.5), ("主席好", 1.0), ("各位好", 1.0), ("大家好", 0.8),
    ("你好", 0.8), ("發言即計時", 1.5), ("開始計時", 1.0), ("計時開始", 1.0), ("我直接開始", 1.0),
]
START_CUE_HEAD = 10  # 只看每句開頭幾個字
GAP_BONUS = (3.0, 0.5)  # 前面停頓超過 3 秒，加 0.5 分

_DIGITS = str.maketrans({"1": "一", "2": "二", "3": "三", "4": "四"})
_CN_NUM = {"一": 1, "二": 2, "三": 3}

TITLE_RE = re.compile(
    r"^(?P<side>正方|反方)(?P<pos>[一二三])辯(?P<kind>申論|質詢|小結|結辯)"
    r"(?:(?P<side2>正方|反方)(?P<pos2>[一二三])辯)?$"
)


def normalize(py: str) -> str:
    """模糊拼音：照台灣口音，捲舌與不捲舌、前後鼻音視為相同。"""
    for a, b in (("zh", "z"), ("ch", "c"), ("sh", "s")):
        if py.startswith(a):
            py = b + py[len(a):]
    if py.endswith("eng"):
        py = py[:-3] + "en"
    elif py.endswith("ing"):
        py = py[:-3] + "in"
    return py


def is_hanzi(ch: str) -> bool:
    return 0x4E00 <= ord(ch) <= 0x9FFF


def to_syllables(text: str) -> list[str]:
    """每個漢字一個無聲調的模糊拼音；非漢字略過。"""
    text = text.translate(_DIGITS)
    return [normalize(lazy_pinyin(ch, style=Style.NORMAL)[0]) for ch in text if is_hanzi(ch)]


def fuzzy_at(syls: list[str], pattern: list[str], max_miss: int) -> bool:
    """syls 開頭是不是 pattern（最多錯 max_miss 個字，第一個字要對）。"""
    if len(syls) < len(pattern) or not pattern or syls[0] != pattern[0]:
        return False
    return sum(a != b for a, b in zip(syls, pattern)) <= max_miss


def find_start_cues(segments: list[dict]) -> list[dict]:
    """每句開頭有沒有「謝謝主席」之類的發言開頭說法。每句最多一個候選。"""
    pats = [(to_syllables(w), sc) for w, sc in START_CUES]
    out = []
    for i, seg in enumerate(segments):
        syls = to_syllables(seg["text"])[:START_CUE_HEAD]
        best = 0.0
        for pat, sc in pats:
            miss = 1 if len(pat) >= 4 else 0
            if any(fuzzy_at(syls[k:], pat, miss) for k in range(len(syls))):
                best = max(best, sc)
        if best <= 0:
            continue
        gap = seg["start"] - (segments[i - 1]["end"] if i else 0.0)
        if gap >= GAP_BONUS[0]:
            best += GAP_BONUS[1]
        out.append({
            "stageId": "*",
            "kind": "start",
            "time": seg["start"],
            "startTime": seg["start"],
            "segment": i,
            "segmentStart": seg["start"],
            "segmentEnd": seg["end"],
            "score": round(best, 2),
            "text": seg["text"],
        })
    return out


def _py(words: list[str]) -> list[list[str]]:
    return [to_syllables(w) for w in words]


@dataclass
class StageKey:
    """從賽制檔環節標題解析出的比對目標。"""

    id: str
    type: str
    kind: str  # KIND_WORDS 的鍵
    side: str | None = None  # 發言方或質詢方
    pos: int | None = None
    side2: str | None = None  # 質詢的答辯方
    pos2: int | None = None


def parse_stage(stage: dict) -> StageKey | None:
    if stage["type"] == "free":
        return StageKey(stage["id"], "free", "自由辯論")
    if stage["type"] == "shared":
        return None
    m = TITLE_RE.match(stage["title"])
    if not m:
        return None
    return StageKey(
        stage["id"], stage["type"], m["kind"],
        side="pro" if m["side"] == "正方" else "con", pos=_CN_NUM[m["pos"]],
        side2=({"正方": "pro", "反方": "con"}[m["side2"]] if m["side2"] else None),
        pos2=_CN_NUM[m["pos2"]] if m["pos2"] else None,
    )


@dataclass
class Syl:
    py: str
    t: float  # 這個字大約的時間（秒）
    seg: int


def syllable_stream(segments: list[dict]) -> list[Syl]:
    stream: list[Syl] = []
    for i, seg in enumerate(segments):
        syls = to_syllables(seg["text"])
        n = len(syls)
        for j, py in enumerate(syls):
            t = seg["start"] + (seg["end"] - seg["start"]) * (j / max(n, 1))
            stream.append(Syl(py, t, i))
    return stream


def find_all(stream: list[Syl], pattern: list[str]) -> list[int]:
    n = len(pattern)
    if n == 0:
        return []
    return [i for i in range(len(stream) - n + 1)
            if all(stream[i + k].py == pattern[k] for k in range(n))]


def _mentions(stream: list[Syl], lo: int, hi: int) -> list[tuple[int, str, int | None]]:
    """視窗內提到的（位置, 持方, 辯位）。「正方一辯」→ (i, pro, 1)；只有「正方」→ (i, pro, None)。"""
    found = []
    for side, words in SIDE_WORDS.items():
        for pat in _py(words):
            for i in find_all(stream[lo:hi], pat):
                at = lo + i + len(pat)
                pos = None
                for p, pwords in POSITION_WORDS.items():
                    for ppat in _py(pwords):
                        if [s.py for s in stream[at:at + len(ppat)]] == ppat:
                            pos = p
                found.append((lo + i, side, pos))
    return sorted(found)


WINDOW = 12  # 環節名稱前後看幾個字
ANNOUNCE_TO_START = 45.0  # 宣告後多久內的發言開頭算同一個環節（秒）


def score_stage(key: StageKey, mentions: list[tuple[int, str, int | None]], kind_at: int) -> float:
    """環節名稱出現在 kind_at；看附近提到的持方與辯位，算像不像這個環節的宣告。"""
    if key.type == "free":
        return 2.0
    before = [m for m in mentions if m[0] < kind_at]
    after = [m for m in mentions if m[0] > kind_at]
    score = 1.0
    if key.type == "speech":
        # 「正方一辯申論」：持方辯位在前；也接受「申論，正方一辯」
        near = (before[-1:] + after[:1])
        best = -0.5  # 只有環節名稱、沒提到持方：很可能只是發言中提到
        for _, side, pos in near:
            if side != key.side:
                best = max(best, -1.0)  # 明確說了另一方
                continue
            best = max(best, 1.0 + (1.0 if pos == key.pos else (-1.0 if pos else 0.0)))
        return score + best
    # 質詢：「反方三辯質詢正方一辯」
    asker = before[-1:] or []
    answerer = after[:1] or []
    if not asker and not answerer:
        return 0.5  # 只有「質詢」兩個字
    for group, side, pos in ((asker, key.side, key.pos), (answerer, key.side2, key.pos2)):
        for _, s, p in group:
            if s == side:
                score += 1.0 + (0.5 if p == pos else (-0.5 if p else 0.0))
            else:
                score -= 1.0
    return score


NEGATION = to_syllables("不是")
_TAIL_WORDS = [w for ws in (*SIDE_WORDS.values(), *KIND_WORDS.values()) for w in ws] + ["分鐘", "分半", "計時", "響"]


def _is_announcement_tail(text: str) -> bool:
    syls = to_syllables(text)
    if len(syls) > 12:
        return False
    return any(find_all_py(syls, to_syllables(w)) for w in _TAIL_WORDS)


def find_all_py(syls: list[str], pat: list[str]) -> bool:
    n = len(pat)
    return any(syls[i:i + n] == pat for i in range(len(syls) - n + 1))


def find_announcements(pkg: Package, transcript_name: str = "transcript.json") -> list[dict]:
    fmt = pkg.format()
    segments = read_json(pkg.root / transcript_name)["segments"]
    candidates = find_candidates(segments, fmt)
    write_json(pkg.work / "announcements.json", candidates)
    return candidates


def find_candidates(segments: list[dict], fmt: dict) -> list[dict]:
    keys = [k for k in (parse_stage(s) for s in fmt["stages"]) if k]
    stream = syllable_stream(segments)
    cue_pats = _py(CUE_WORDS)
    out: list[dict] = []
    for kind, words in KIND_WORDS.items():
        kind_keys = [k for k in keys if k.kind == kind]
        if not kind_keys:
            continue
        for pat in _py(words):
            for at in find_all(stream, pat):
                if [x.py for x in stream[max(0, at - 2):at]] == NEGATION:
                    continue  # 「這不是質詢」
                lo, hi = max(0, at - WINDOW), min(len(stream), at + len(pat) + WINDOW)
                mentions = _mentions(stream, lo, hi)
                window_py = [s.py for s in stream[lo:hi]]
                cue = any(
                    any(window_py[i:i + len(c)] == c for i in range(len(window_py)))
                    for c in cue_pats
                )
                seg_i = stream[at].seg
                for key in kind_keys:
                    sc = score_stage(key, mentions, at)
                    if sc <= 0:
                        continue
                    if cue:
                        sc += 0.5
                    out.append({
                        "stageId": key.id,
                        "kind": "announcement",
                        "time": round(stream[at].t, 2),
                        "segment": seg_i,
                        "segmentStart": segments[seg_i]["start"],
                        "segmentEnd": segments[seg_i]["end"],
                        "score": round(sc, 2),
                        "text": segments[seg_i]["text"],
                    })
    # 同一句同一環節只留分數最高的
    best: dict[tuple[str, int], dict] = {}
    for c in out:
        k = (c["stageId"], c["segment"])
        if k not in best or c["score"] > best[k]["score"]:
            best[k] = c
    starts = find_start_cues(segments)
    announcements = list(best.values())
    for c in announcements:
        # 宣告之後 ANNOUNCE_TO_START 秒內有發言開頭說法：環節從那裡開始，加分
        follow = [s for s in starts
                  if c["segmentEnd"] - 0.5 <= s["startTime"] <= c["segmentEnd"] + ANNOUNCE_TO_START]
        if follow:
            c["startTime"] = follow[0]["startTime"]
            c["score"] = round(c["score"] + follow[0]["score"], 2)
        else:
            # 宣告的補充句（「反方三辯，三分半」）緊接在後，跳過
            nxt = c["segment"] + 1
            while (nxt + 1 < len(segments)
                   and segments[nxt]["start"] - segments[nxt - 1]["end"] < 2.0
                   and _is_announcement_tail(segments[nxt]["text"])):
                nxt += 1
            c["startTime"] = segments[nxt]["start"] if nxt < len(segments) else c["segmentEnd"]
    return sorted(announcements + starts, key=lambda c: (c["startTime"], c["stageId"]))
