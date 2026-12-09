"""AI 代理在對話裡檢查待確認用的工具（.claude/skills/review-room/SKILL.md，D-031、D-032）。

- review_context：把待確認環節的線索與起點前後的逐字稿整理成文字，給代理讀。
- set_stage：代理的判斷寫回 timeline.json，依據記為 agent，附理由。
"""

from __future__ import annotations

from .announce import find_candidates
from .package import Package, read_json, write_json

BEFORE, AFTER = 90.0, 45.0  # 起點前後各給幾秒的逐字稿
END_GRACE = 15.0


def _fmt(t: float) -> str:
    return f"{int(t // 60)}:{int(t % 60):02d}"


def review_context(pkg: Package, stage_ids: list[str] | None = None, include_all: bool = False) -> str:
    tl = read_json(pkg.root / "timeline.json")
    segs = read_json(pkg.root / "transcript.json")["segments"]
    cands = find_candidates(segs, pkg.format())
    lines = [f"# {pkg.root.name}：{tl['format']}，長度 {_fmt(tl['duration'])}"]
    if tl.get("notRecorded"):
        lines.append(f"沒錄到的環節：{', '.join(tl['notRecorded'])}")
    lines.append("環節順序與目前起點：")
    for st in tl["stages"]:
        mark = "待確認" if st["needsReview"] else ""
        lines.append(f"  {st['id']:<12}{st['title']:<14}{_fmt(st['start']):>6}–{_fmt(st['end']):<6}"
                     f" 規定 {_fmt(st['duration'])}  依據 {st['basis']} {mark}")
    targets = [s for s in tl["stages"]
               if (stage_ids and s["id"] in stage_ids) or (not stage_ids and (include_all or s["needsReview"]))]
    for st in targets:
        i = tl["stages"].index(st)
        prev = tl["stages"][i - 1] if i else None
        nxt = tl["stages"][i + 1] if i + 1 < len(tl["stages"]) else None
        speakers = "、".join(f"{tl['sideLabels'][sp['side']]}{sp['position']}辯" for sp in st["speakers"]) or "雙方"
        lines += ["", f"## {st['id']}（{st['title']}）", f"目前起點 {_fmt(st['start'])}（{st['start']:.1f} 秒），"
                  f"規定 {_fmt(st['duration'])}，發言：{speakers}，依據 {st['basis']}，線索 {st.get('evidence')}"]
        if prev:
            lines.append(f"前一個：{prev['title']} {_fmt(prev['start'])}–{_fmt(prev['end'])}")
        if nxt:
            lines.append(f"後一個：{nxt['title']} 起點 {_fmt(nxt['start'])}")
        near = [c for c in cands if abs(c["startTime"] - st["start"]) <= 150]
        near.sort(key=lambda c: -c["score"])
        if near:
            lines.append("附近的開始候選（分數高到低）：")
            for c in near[:6]:
                kind = "宣告→" + c["stageId"] if c["kind"] == "announcement" else "發言開頭"
                lines.append(f"  {_fmt(c['startTime'])}（{c['startTime']:.1f}）{kind} 分數 {c['score']}")
        lines.append(f"逐字稿（{_fmt(st['start'] - BEFORE)}～{_fmt(st['start'] + AFTER)}；「⋯停 N 秒」是停頓）：")
        last_end = None
        for s in segs:
            if st["start"] - BEFORE <= s["start"] <= st["start"] + AFTER:
                if last_end is not None and s["start"] - last_end >= 3:
                    lines.append(f"    ⋯停 {s['start'] - last_end:.0f} 秒")
                here = " ◀ 目前起點" if abs(s["start"] - st["start"]) < 0.05 else ""
                lines.append(f"  {s['start']:7.1f} {s['text']}{here}")
                last_end = s["end"]
    return "\n".join(lines)


def set_stage(pkg: Package, stage_id: str, start: float | None, note: str, sure: bool) -> dict:
    """代理修改或確認一個環節。start 為 None 表示起點不變、只確認。"""
    path = pkg.root / "timeline.json"
    tl = read_json(path)
    idx = {s["id"]: i for i, s in enumerate(tl["stages"])}
    if stage_id not in idx:
        raise SystemExit(f"沒有環節 {stage_id}；可用：{', '.join(idx)}")
    i = idx[stage_id]
    st = tl["stages"][i]
    if start is not None and abs(start - st["start"]) > 0.3:
        # 記下規則原本的起點與依據，檢討台的「還原」會用到（D-031）
        st.setdefault("ruleStart", st["start"])
        st.setdefault("ruleBasis", st["basis"])
        prev = tl["stages"][i - 1] if i else None
        nxt = tl["stages"][i + 1] if i + 1 < len(tl["stages"]) else None
        lo = prev["start"] + 1 if prev else 0.0
        hi = nxt["start"] - 1 if nxt else tl["duration"]
        start = round(min(max(start, lo), hi), 2)
        st["start"] = start
        if st["end"] <= start:
            st["end"] = min(nxt["start"] if nxt else tl["duration"], start + st["duration"] + END_GRACE)
        if nxt and st["end"] > nxt["start"]:
            st["end"] = nxt["start"]
        if prev and prev["end"] > start:
            prev["end"] = start
        st["basis"] = "agent"
    st["needsReview"] = not sure
    st["agentNote"] = f"{note}（對話中的 AI 代理）"
    write_json(path, tl)
    return st
