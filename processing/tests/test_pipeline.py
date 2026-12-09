"""用合成逐字稿測宣告比對與對齊。合成資料不含任何真實練習賽內容。"""

from drr.align import build_timeline_data, stage_seconds
from drr.announce import find_candidates, parse_stage, to_syllables
from drr.package import load_format

FMT = load_format("xuxi")

# 每個環節的宣告句：刻意放入同音誤認（深論、直訓、節變、一遍）與口語說法（立論）
ANNOUNCE = {
    "pro1": "好那我們開始，有請正方一辯深論",
    "conCx1": "接下來有請反方三辯直訓正方一辯",
    "con1": "接下來是反方一辯立論",
    "proCx1": "有請正方三辯質詢反方一辯",
    "pro2": "接下來有請正方二辯申論",
    "conCx2": "有請反方二辯質詢正方二遍",
    "con2": "有請反方二辯申論",
    "proCx2": "接下來是正方二辯質詢反方二辯",
    "proSum": "有請正方一辯小結",
    "conSum": "有請反方一辯小結",
    "freeDebate": "接下來進入自由辯論，由正方先開始",
    "conClosing": "有請反方三辯節變",
    "proClosing": "最後有請正方三辯結辯",
}


def synth(skip: set[str] = frozenset(), chitchat_after: dict[str, float] | None = None):
    """照賽制順序產生逐字稿：宣告一句，接著每 10 秒一句發言內容。"""
    chitchat_after = chitchat_after or {}
    segs, truth, t = [], {}, 30.0
    for st in FMT["stages"]:
        if st["id"] not in skip:
            segs.append({"start": t, "end": t + 3, "text": ANNOUNCE[st["id"]]})
        t += 4
        truth[st["id"]] = t
        end = t + stage_seconds(st) - 5
        while t < end:
            segs.append({"start": t, "end": t + 8, "text": "我方認為這個政策的效益大於成本"})
            t += 10
        t += 5 + chitchat_after.get(st["id"], 0)
        if st["id"] in chitchat_after:
            segs.append({"start": t - 20, "end": t - 15, "text": "等一下麥克風好像沒聲音"})
    return segs, truth, t + 30


def test_syllables_homophones():
    assert to_syllables("深論") == to_syllables("申論")
    assert to_syllables("直訓") == to_syllables("質詢")
    assert to_syllables("節變") == to_syllables("結辯")
    assert to_syllables("1遍") == to_syllables("一辯")


def test_parse_stage_titles():
    keys = {s["id"]: parse_stage(s) for s in FMT["stages"]}
    assert keys["conCx1"].side == "con" and keys["conCx1"].pos == 3
    assert keys["conCx1"].side2 == "pro" and keys["conCx1"].pos2 == 1
    assert keys["freeDebate"].kind == "自由辯論"
    assert all(k is not None for k in keys.values())


def test_candidates_found_for_every_stage():
    segs, _, _ = synth()
    found = {c["stageId"] for c in find_candidates(segs, FMT)
             if c["kind"] == "announcement" and c["score"] >= 2}
    assert found == {s["id"] for s in FMT["stages"]}


def test_timeline_matches_truth():
    segs, truth, total = synth(chitchat_after={"proCx2": 120})
    tl = build_timeline_data(segs, FMT, total)
    for st in tl["stages"]:
        assert abs(st["start"] - truth[st["id"]]) < 5, st
        assert st["basis"] == "announcement"


def test_missing_announcement_is_estimated_and_flagged():
    segs, truth, total = synth(skip={"con2"})
    tl = build_timeline_data(segs, FMT, total)
    by_id = {s["id"]: s for s in tl["stages"]}
    assert by_id["con2"]["basis"] == "format"
    assert by_id["con2"]["needsReview"]
    assert abs(by_id["con2"]["start"] - truth["con2"]) < 30
    assert abs(by_id["proCx2"]["start"] - truth["proCx2"]) < 5


def test_mention_inside_speech_is_not_chosen():
    """辯士在發言中提到「對方一辯申論」之類的話，不能被當成宣告。"""
    segs, truth, total = synth()
    i = next(k for k, s in enumerate(segs) if s["start"] > truth["proSum"] + 60)
    segs[i] = dict(segs[i], text="剛剛正方二辯申論裡面說的根本不成立")
    tl = build_timeline_data(segs, FMT, total)
    by_id = {s["id"]: s for s in tl["stages"]}
    assert abs(by_id["pro2"]["start"] - truth["pro2"]) < 5


def synth_no_announce(start_index: int = 0):
    """沒有主席宣告的練習賽：只有停頓、試音與招呼語。從第 start_index 個環節才開始錄。"""
    segs, truth, t = [], {}, 20.0
    for st in FMT["stages"][start_index:]:
        # 環節之間：停頓、試音、填充
        t += 25
        segs.append({"start": t, "end": t + 2, "text": "請問聽得到嗎"})
        segs.append({"start": t + 3, "end": t + 4, "text": "可以"})
        t += 6
        truth[st["id"]] = t
        segs.append({"start": t, "end": t + 2, "text": "謝謝主席各位好" if st["type"] != "cross" else "對方辯友你好"})
        t += 3
        end = truth[st["id"]] + stage_seconds(st) - 5
        while t < end:
            segs.append({"start": t, "end": t + 8, "text": "我方認為這個政策的效益大於成本"})
            t += 9
    return segs, truth, t + 20


def test_no_announcements_uses_pauses_and_greetings():
    segs, truth, total = synth_no_announce()
    tl = build_timeline_data(segs, FMT, total)
    for st in tl["stages"]:
        assert abs(st["start"] - truth[st["id"]]) < 5, st
    # 沒有任何宣告：環節身分只靠順序，全部待確認
    assert all(st["needsReview"] for st in tl["stages"])


def test_recording_starts_late():
    """錄音從第 3 個環節才開始：前兩個環節標為沒錄到，後面不能整串錯位。"""
    segs, truth, total = synth_no_announce(start_index=2)
    # 加一句宣告讓身分可以確定（真實比賽常在中途有一句宣告）
    t = truth["freeDebate"] - 10
    segs.append({"start": t, "end": t + 3, "text": "接下來進入自由辯論"})
    segs.sort(key=lambda s: s["start"])
    tl = build_timeline_data(segs, FMT, total)
    assert tl["notRecorded"] == ["pro1", "conCx1"]
    for st in tl["stages"]:
        assert abs(st["start"] - truth[st["id"]]) < 5, st


def test_realign_keeps_manual_edits():
    from drr.align import keep_manual

    segs, truth, total = synth()
    old = build_timeline_data(segs, FMT, total)
    old["stages"][1]["start"] = 123.0
    old["stages"][1]["basis"] = "manual"
    old["stages"][1]["needsReview"] = False
    old["stages"][10]["turns"] = [{"start": 1.0, "side": "con", "basis": "manual"}]
    new = keep_manual(build_timeline_data(segs, FMT, total), old)
    assert new["stages"][1]["start"] == 123.0 and new["stages"][1]["basis"] == "manual"
    assert new["stages"][10]["turns"][0]["basis"] == "manual"
    assert new["stages"][2]["basis"] != "manual"


def test_clean_segments_drops_repeats_and_outros():
    from drr.transcribe import clean_segments

    segs = [{"start": i, "end": i + 1, "text": t} for i, t in enumerate(
        ["開始", "好", "好", "我就是", "我就是", "我就是", "我就是", "結束", "請點贊訂閱"])]
    out, removed = clean_segments(segs)
    assert [s["text"] for s in out] == ["開始", "好", "好", "我就是", "結束"]
    assert removed == 4
