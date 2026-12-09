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
    ("對方辯友", 1.0), ("你好", 0.8), ("您好", 0.8),
    ("發言即計時", 1.5), ("開始計時", 1.0), ("計時開始", 1.0), ("我直接開始", 1.0),
]
START_CUE_HEAD = 10  # 只看每句開頭幾個字
# 停頓：環節之間通常有停頓或閒聊。停頓 PAUSE_MIN 秒以上開始加分，每 PAUSE_UNIT 秒 1 分，最多 PAUSE_MAX 分。
# 停頓只說明前一段結束了，不代表下一段馬上開始（中間可能閒聊），所以分數比招呼語低
PAUSE_MIN, PAUSE_UNIT, PAUSE_MAX = 6.0, 30.0, 0.7
BOUNDARY_MIN_SCORE = 0.3  # 低於這個分數不當作環節開始的候選
# 停頓之後、正式開始之前常有的試音與填充：這些句子跳過，環節從下一句開始
META_WORDS = ["聽得到", "聽到嗎", "清楚嗎", "清楚的嗎", "開始吧", "好了嗎", "可以了嗎", "喂", "麥克風", "收音",
              "等一下", "等等"]
META_LOOKAHEAD = 20.0  # 候選起點後這幾秒內還在試音，就表示還沒開始
GREETINGS = ("主席", "各位好", "大家好", "你好", "您好")
FILLER_MAX_HANZI = 3  # 三個字以內的句子（「好」「可以」「歡迎」）當作填充
# 開始前的指令（「那我直接開始喔」「發言即計時」）：短句裡有這些詞，環節從下一句開始
GO_WORDS = ["開始", "計時"]
GO_MAX_HANZI = 8
SKIP_WINDOW = 15.0  # 往後最多跳過幾秒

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


def _is_skippable(text: str) -> bool:
    hanzi = [ch for ch in text if is_hanzi(ch)]
    if len(hanzi) <= GO_MAX_HANZI and any(w in text for w in GO_WORDS):
        return True
    if len(hanzi) <= FILLER_MAX_HANZI and not any(w in text for w in GREETINGS):
        return True
    return any(w in text for w in META_WORDS)


def _speech_start(segments: list[dict], i: int) -> int:
    """從第 i 句開始，跳過試音與填充句，回傳正式開始的那一句。"""
    j = i
    while (j + 1 < len(segments) and _is_skippable(segments[j]["text"])
           and segments[j + 1]["start"] - segments[i]["start"] <= SKIP_WINDOW):
        j += 1
    return j


def find_start_cues(segments: list[dict]) -> list[dict]:
    """環節開始的候選：前面有停頓、開頭有招呼語、前一句是結尾的「謝謝」。

    不知道是哪個環節（stageId 為 *），交給對齊時依賽制順序與時長決定。
    """
    pats = [(to_syllables(w), sc) for w, sc in START_CUES]
    out = []
    for i, seg in enumerate(segments):
        gap = seg["start"] - (segments[i - 1]["end"] if i else 0.0)
        score = 0.0
        if gap >= PAUSE_MIN:
            score += min(PAUSE_MAX, gap / PAUSE_UNIT)
        j = _speech_start(segments, i) if gap >= PAUSE_MIN else i
        cue = 0.0
        for k in range(i, j + 1):
            syls = to_syllables(segments[k]["text"])[:START_CUE_HEAD]
            for pat, sc in pats:
                miss = 1 if len(pat) >= 4 else 0
                if any(fuzzy_at(syls[m:], pat, miss) for m in range(len(syls))):
                    cue = max(cue, sc)
        # 停頓後 SKIP_WINDOW 秒內有招呼語（不是試音句）：從招呼語那句開始
        k0 = j
        if gap >= PAUSE_MIN:
            for k in range(i, len(segments)):
                if segments[k]["start"] - seg["start"] > SKIP_WINDOW:
                    break
                txt = segments[k]["text"]
                if any(w in txt for w in GREETINGS) and not any(w in txt for w in META_WORDS):
                    k0 = max(k, j) if k < j and _is_skippable(txt) else k
                    syls = to_syllables(txt)[:START_CUE_HEAD]
                    for pat, sc in pats:
                        miss = 1 if len(pat) >= 4 else 0
                        if any(fuzzy_at(syls[m:], pat, miss) for m in range(len(syls))):
                            cue = max(cue, sc)
                    break
        # 起點後不久還在試音（「聽得到嗎」「可以開始了嗎」）：起點延到試音之後
        k = k0
        while k < len(segments) and segments[k]["start"] - segments[k0]["start"] <= META_LOOKAHEAD:
            if any(w in segments[k]["text"] for w in META_WORDS) and k + 1 < len(segments):
                k0 = _speech_start(segments, k + 1)
                k = k0
                continue
            k += 1
        score += cue
        if score < BOUNDARY_MIN_SCORE:
            continue
        out.append({
            "stageId": "*",
            "kind": "start",
            "time": seg["start"],
            "startTime": segments[k0]["start"],
            "segment": k0,
            "segmentStart": segments[k0]["start"],
            "segmentEnd": segments[k0]["end"],
            "score": round(score, 2),
            "text": segments[k0]["text"],
        })
    # 同一個開始時間只留分數最高的
    best: dict[float, dict] = {}
    for c in out:
        if c["startTime"] not in best or c["score"] > best[c["startTime"]]["score"]:
            best[c["startTime"]] = c
    return sorted(best.values(), key=lambda c: c["startTime"])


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
ANNOUNCE_TO_START = 45.0  # 宣告後多久內的招呼語算同一個環節（秒）
ANNOUNCE_LOOKAHEAD = 180.0  # 宣告後沒有馬上開始時，往後找下一個環節開始候選的範圍（秒）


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
RUN_BREAK = 15.0  # 停頓超過幾秒，算一段連續發言結束
SUSTAINED = 30.0  # 宣告後的那句，後面要連續發言這麼久，才算環節馬上開始


def speech_run(segments: list[dict], start: float) -> float:
    """從 start 起連續發言多久：一路往後，直到停頓超過 RUN_BREAK 秒。"""
    last = start
    for seg in segments:
        if seg["end"] <= start:
            continue
        if seg["start"] - last > RUN_BREAK:
            break
        last = max(last, seg["end"])
    return last - start


def _link_announcement(c: dict, segments: list[dict], starts: list[dict]) -> None:
    """宣告之後，環節從哪裡開始：
    1. 宣告後 ANNOUNCE_TO_START 秒內有招呼語（「謝謝主席」）：從那裡開始，加分；
    2. 宣告後緊接著就有正式發言：從那句開始；
    3. 否則（宣告後先閒聊、試音）：往後找下一個環節開始候選。
    """
    end = c["segmentEnd"]
    greet = [s for s in starts if end - 0.5 <= s["startTime"] <= end + ANNOUNCE_TO_START
             and any(w in s["text"] for w in GREETINGS)]
    if greet:
        c["startTime"] = greet[0]["startTime"]
        c["score"] = round(c["score"] + greet[0]["score"], 2)
        return
    nxt = c["segment"] + 1
    while (nxt + 1 < len(segments)
           and segments[nxt]["start"] - segments[nxt - 1]["end"] < 2.0
           and _is_announcement_tail(segments[nxt]["text"])):
        nxt += 1
    if (nxt < len(segments) and segments[nxt]["start"] - end < 5.0
            and not _is_skippable(segments[nxt]["text"])
            and speech_run(segments, segments[nxt]["start"]) >= SUSTAINED):
        c["startTime"] = segments[nxt]["start"]
        return
    later = [s for s in starts if end < s["startTime"] <= end + ANNOUNCE_LOOKAHEAD]
    if later:
        c["startTime"] = later[0]["startTime"]
        c["score"] = round(c["score"] + later[0]["score"], 2)
        return
    c["startTime"] = segments[nxt]["start"] if nxt < len(segments) else end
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
                    continue  # 例如「這不算質詢」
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
        _link_announcement(c, segments, starts)
    return sorted(announcements + starts, key=lambda c: (c["startTime"], c["stageId"]))
