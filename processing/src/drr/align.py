"""對齊賽制：把宣告候選對到賽制的環節順序，產生 timeline.json。

- 每個環節最多選一個宣告候選，時間必須照環節順序遞增。
- 兩個宣告的間隔要和中間環節的時長合理：太短不行（辯士最多提早一半結束），
  太長扣一點分（環節之間可能有閒聊）。
- 沒選到宣告的環節，依據記為「賽制」，用前後環節與時長推估，標「待確認」。
"""

from __future__ import annotations

from .announce import find_candidates, parse_stage, speech_run
from .package import Package, read_json, write_json

MISS_PENALTY = 1.5  # 中間少對到一個環節扣的分
EDGE_MISS_PENALTY = 1.0  # 開頭或結尾少對到（錄音晚開始、早結束很常見）
RUN_FRACTION = 0.6  # 從環節起點起的連續發言，至少要有規定時長的幾成
OVERHEAD = 20.0  # 每個環節之間大約的宣告與換場時間（秒）
MIN_FRACTION = 0.5  # 環節至少用掉時長的幾成
END_GRACE = 15.0  # 環節結束可以超過規定時長幾秒
REVIEW_SCORE = 2.0  # 分數低於這個就標待確認
NOT_RECORDED_SLACK = 30.0  # 推估起點早於錄音開頭超過幾秒，就當作沒錄到
NOT_RECORDED = object()


def stage_seconds(stage: dict) -> float:
    """環節時長（秒）。自由辯論的 duration 是每方的時間，雙方合計乘 2（見 formats/README.md）。"""
    d = stage.get("duration", 0) / 1000
    return d * 2 if stage["type"] == "free" else d


def _gap_penalty(dt: float, durs: list[float]) -> float | None:
    """兩個宣告相隔 dt 秒、中間是 durs 這些環節。不可能就回傳 None。"""
    total = sum(durs)
    if dt < MIN_FRACTION * total:
        return None
    expected = total + OVERHEAD * len(durs)
    diff = dt - expected
    if diff < 0:
        return -diff / 60.0
    return diff / 300.0


def choose_anchors(stages: list[dict], candidates: list[dict],
                   segments: list[dict] | None = None,
                   media_duration: float | None = None) -> dict[int, dict]:
    """動態規劃：為每個環節選 0 或 1 個候選，總分最高。回傳 {環節序號: 候選}。

    除了候選本身的分數，還看：
    - 起點加上最短時長，不能超過錄音結尾；
    - 從起點起的連續發言夠不夠長（自由辯論要 6 分鐘，這是分辨它最可靠的線索）。
    """
    n = len(stages)
    durs = [stage_seconds(s) for s in stages]
    by_stage: dict[int, list[dict]] = {i: [] for i in range(n)}
    idx = {s["id"]: i for i, s in enumerate(stages)}
    for c in candidates:
        if c["stageId"] == "*":  # 發言開頭：哪個環節都可能
            for i in range(n):
                by_stage[i].append(c)
        elif c["stageId"] in idx:
            by_stage[idx[c["stageId"]]].append(c)

    runs: dict[float, float] = {}

    def fit(i: int, c: dict) -> float | None:
        """候選 c 當作環節 i 的起點，額外加減的分數；不可能就回傳 None。"""
        if media_duration is not None and c["startTime"] + MIN_FRACTION * durs[i] > media_duration:
            return None
        if segments is None:
            return 0.0
        if c["startTime"] not in runs:
            runs[c["startTime"]] = speech_run(segments, c["startTime"])
        short = RUN_FRACTION * durs[i] - runs[c["startTime"]]
        return -max(0.0, short) / 60.0

    def miss(count: int, edge: bool) -> float:
        return count * (EDGE_MISS_PENALTY if edge else MISS_PENALTY)

    # 節點 (i, k)：環節 i 選第 k 個候選
    best: dict[tuple[int, int], tuple[float, tuple[int, int] | None]] = {}
    for i in range(n):
        for k, c in enumerate(by_stage[i]):
            bonus = fit(i, c)
            if bonus is None:
                continue
            top = (c["score"] + bonus - miss(i, edge=True), None)  # 前面環節都沒對到
            for (j, kk), (val, _) in list(best.items()):
                if j >= i:
                    continue
                pen = _gap_penalty(c["startTime"] - by_stage[j][kk]["startTime"], durs[j:i])
                if pen is None:
                    continue
                v = val + c["score"] + bonus - pen - miss(i - j - 1, edge=False)
                if v > top[0]:
                    top = (v, (j, kk))
            best[(i, k)] = top
    if not best:
        return {}
    end = max(best, key=lambda node: best[node][0] - miss(n - 1 - node[0], edge=True))
    chosen: dict[int, dict] = {}
    node: tuple[int, int] | None = end
    while node is not None:
        chosen[node[0]] = by_stage[node[0]][node[1]]
        node = best[node][1]
    return chosen


def build_timeline_data(segments: list[dict], fmt: dict, media_duration: float) -> dict:
    stages = fmt["stages"]
    n = len(stages)
    durs = [stage_seconds(s) for s in stages]
    candidates = find_candidates(segments, fmt)
    anchors = choose_anchors(stages, candidates, segments, media_duration)
    # 整場都沒有聽到任何環節的宣告：環節身分只靠順序推得，全部標待確認
    identity_known = any(c["kind"] == "announcement" for c in anchors.values())

    starts: list[float | None] = [None] * n
    for i, c in anchors.items():
        starts[i] = c["startTime"]

    # 沒對到的環節：在前後兩個已知起點之間依時長分配
    i = 0
    while i < n:
        if starts[i] is not None:
            i += 1
            continue
        j = i
        while j < n and starts[j] is None:
            j += 1
        prev_t = starts[i - 1] if i > 0 else None
        next_t = starts[j] if j < n else None
        if prev_t is None and next_t is None:
            t = 0.0
            for k in range(i, j):
                starts[k] = t
                t += durs[k] + OVERHEAD
        elif prev_t is None:
            # 錄音開始前的環節：推估起點早於錄音開頭太多，就當作沒錄到
            t = next_t
            for k in range(j - 1, i - 1, -1):
                t = t - durs[k] - OVERHEAD
                starts[k] = t if t > -NOT_RECORDED_SLACK else NOT_RECORDED
                t = max(t, 0.0)
        elif next_t is None:
            # 錄音結束後的環節：推估起點超過錄音結尾，就當作沒錄到
            t = prev_t
            for k in range(i, j):
                t += durs[k - 1] + OVERHEAD
                starts[k] = t if t < media_duration - 10 else NOT_RECORDED
        else:
            span = next_t - prev_t
            weights = durs[i - 1:j]
            t = prev_t
            for k in range(i, j):
                t += span * durs[k - 1] / sum(weights)
                starts[k] = t
        i = j

    out = []
    not_recorded = []
    for i, st in enumerate(stages):
        if starts[i] is NOT_RECORDED:
            not_recorded.append(st["id"])
            continue
        start = max(0.0, float(starts[i]))
        nxt = next((x for x in starts[i + 1:] if x is not NOT_RECORDED), None)
        bound = nxt if nxt is not None else media_duration
        limit = min(bound, start + durs[i] + END_GRACE)
        spoken = [s["end"] for s in segments if start <= s["start"] < limit]
        end = min(max(spoken), limit) if spoken else limit
        key = parse_stage(st)
        speakers = []
        if key and key.side:
            speakers.append({"side": key.side, "position": key.pos})
        if key and key.side2:
            speakers.append({"side": key.side2, "position": key.pos2})
        ann = anchors.get(i)
        out.append({
            "id": st["id"],
            "title": st["title"],
            "type": st["type"],
            "start": round(start, 2),
            "end": round(max(end, start), 2),
            "duration": durs[i],  # 規定時長（秒）
            "speakers": speakers,
            # 依據：聽到宣告才算「宣告」；靠發言開頭說法定時間、照順序認環節，算「賽制」
            "basis": "announcement" if ann and ann["kind"] == "announcement" else "format",
            "needsReview": (ann is None) or ann["score"] < REVIEW_SCORE or not identity_known,
            "evidence": (
                {"kind": ann["kind"], "time": ann["segmentStart"], "score": ann["score"]}
                if ann else None
            ),
        })
    return {
        "schema": 1,
        "format": fmt.get("name"),
        "speakersPerSide": fmt.get("speakersPerSide", 3),
        "sideLabels": fmt.get("sideLabels", {"pro": "正方", "con": "反方"}),
        "duration": round(media_duration, 2),
        "stages": out,
        "notRecorded": not_recorded,
    }


def keep_manual(new: dict, old: dict) -> dict:
    """重跑對齊時保留人工修正：人工改過的起訖、確認過的環節、人工標的換邊。"""
    old_by_id = {s["id"]: s for s in old.get("stages", [])}
    for st in new["stages"]:
        o = old_by_id.get(st["id"])
        if not o:
            continue
        if o.get("basis") == "manual":
            for k in ("start", "end", "basis", "needsReview"):
                st[k] = o[k]
        elif o.get("needsReview") is False and st["needsReview"] and abs(o["start"] - st["start"]) < 1:
            st["needsReview"] = False  # 有人確認過，起點也沒變
        manual_turns = [x for x in o.get("turns", []) if x.get("basis") == "manual"]
        if o.get("turns"):
            st["turns"] = o["turns"] if manual_turns else st.get("turns", [])
    return new


def build_timeline(pkg: Package, transcript_name: str = "transcript.json") -> dict:
    from .convert import PLAYBACK, probe_duration

    segments = read_json(pkg.root / transcript_name)["segments"]
    duration = probe_duration(pkg.root / PLAYBACK)
    tl = build_timeline_data(segments, pkg.format(), duration)
    path = pkg.root / "timeline.json"
    if path.exists():
        tl = keep_manual(tl, read_json(path))
    write_json(path, tl)
    return tl
