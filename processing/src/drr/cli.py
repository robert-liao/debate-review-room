"""指令列：drr init / convert / transcribe / process。"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

from .package import REPO_ROOT, Package, load_format, write_json


def _ask(label: str, given: str | None, interactive: bool) -> str:
    if given is not None:
        return given.strip()
    if not interactive:
        return ""
    try:
        return input(f"{label}（可留空，直接按 Enter）：").strip()
    except EOFError:
        return ""


def cmd_init(args: argparse.Namespace) -> None:
    pkg = Package(args.package)
    if pkg.exists() and not args.force:
        sys.exit(f"{pkg.match_path} 已存在；要覆寫請加 --force")
    load_format(args.format)  # 確認賽制檔存在
    interactive = sys.stdin.isatty() and not args.no_input
    match = {
        "schema": 1,
        "format": args.format,
        "source": Path(args.source).name if args.source else "",
        "date": args.date or "",
        "topic": _ask("辯題", args.topic, interactive),
        "teams": {
            "pro": _ask("正方隊名", args.pro_team, interactive),
            "con": _ask("反方隊名", args.con_team, interactive),
        },
    }
    write_json(pkg.match_path, match)
    print(f"已建立 {pkg.match_path}")


def cmd_convert(args: argparse.Namespace) -> None:
    from .convert import convert

    convert(Package(args.package), Path(args.source), force=args.force)


def cmd_transcribe(args: argparse.Namespace) -> None:
    from .transcribe import transcribe

    out = args.out or "transcript.json"
    data = transcribe(Package(args.package), model=args.model, out_name=out)
    print(f"{len(data['segments'])} 句，耗時 {data['processingSeconds']} 秒")


def cmd_announce(args: argparse.Namespace) -> None:
    from .announce import find_announcements

    pkg = Package(args.package)
    found = find_announcements(pkg, transcript_name=args.transcript)
    print(f"找到 {len(found)} 個宣告候選")


def cmd_align(args: argparse.Namespace) -> None:
    from .align import build_timeline

    tl = build_timeline(Package(args.package), transcript_name=args.transcript)
    print(f"{len(tl['stages'])} 個環節")


def cmd_comments(args: argparse.Namespace) -> None:
    from .transcribe import transcribe_comments

    n = transcribe_comments(Package(args.package), model=args.model, force=args.force)
    print(f"轉了 {n} 則教練意見")


def cmd_clean(args: argparse.Namespace) -> None:
    from .transcribe import clean_transcript

    n = clean_transcript(Package(args.package))
    print(f"刪掉 {n} 句語音辨識幻覺（原檔備份在 work/transcript.raw.json）")


def cmd_voice(args: argparse.Namespace) -> None:
    from .voice import free_debate_turns

    n = free_debate_turns(Package(args.package))
    print(f"標好 {n} 段自由辯論的換邊（依據：聲音）")


def cmd_process(args: argparse.Namespace) -> None:
    """一個指令：建立檢討包 → 轉檔 → 語音轉文字 → 對齊賽制。"""
    from .align import build_timeline
    from .convert import convert
    from .transcribe import transcribe

    pkg = Package(args.package)
    if not pkg.exists():
        args.source = args.source_file
        args.date = None
        args.force = False
        cmd_init(args)
    print("轉檔…")
    convert(pkg, Path(args.source_file))
    print("語音轉文字…")
    data = transcribe(pkg, model=args.model)
    print(f"  {len(data['segments'])} 句，耗時 {data['processingSeconds']} 秒")
    tl = build_timeline(pkg)
    review = sum(1 for s in tl["stages"] if s["needsReview"])
    print(f"對齊賽制：{len(tl['stages'])} 個環節，{review} 個待確認，沒錄到：{tl['notRecorded'] or '無'}")
    print(f"完成：{pkg.root}")


def cmd_review_context(args: argparse.Namespace) -> None:
    from .agent import review_context

    print(review_context(Package(args.package), args.stage or None, args.all))


def cmd_set_stage(args: argparse.Namespace) -> None:
    from .agent import set_stage

    st = set_stage(Package(args.package), args.stage_id, args.start, args.note, args.sure)
    flag = "已確認" if not st["needsReview"] else "仍待使用者確認"
    print(f"{st['id']} 起點 {st['start']}，依據 {st['basis']}，{flag}")


def cmd_share(args: argparse.Namespace) -> None:
    from .handoff import HandoffError, share

    try:
        out = share(Package(args.package), Path(args.out) if args.out else REPO_ROOT / "data" / "outbox")
    except HandoffError as e:
        sys.exit(str(e))
    print(f"交付檔：{out}（{out.stat().st_size / 1e6:.0f} MB）")
    print("放進和教練共用的雲端硬碟資料夾；只開給指定的人。")


def cmd_receive(args: argparse.Namespace) -> None:
    from .handoff import HandoffError, receive

    try:
        r = receive(Package(args.package), Path(args.source))
    except HandoffError as e:
        sys.exit(str(e))
    if r.changed:
        print(f"收回：新意見 {r.added} 則、重錄 {r.rerecorded} 則；修正：{'、'.join(r.edited) or '無'}")
        print(f"原檔備份在 {r.backup}")
        print("檢討台如果開著這一場，請重新開啟檢討包再操作。")
    else:
        print("沒有要收的新內容")
    for w in r.warnings:
        print(f"注意：{w}")


def main(argv: list[str] | None = None) -> None:
    p = argparse.ArgumentParser(prog="drr", description="練習賽紀錄 → 檢討包")
    sub = p.add_subparsers(dest="cmd", required=True)

    s = sub.add_parser("init", help="建立檢討包與 match.json（辯題、隊名可留空）")
    s.add_argument("package")
    s.add_argument("--source", help="練習賽紀錄檔")
    s.add_argument("--format", default="xuxi")
    s.add_argument("--topic")
    s.add_argument("--pro-team")
    s.add_argument("--con-team")
    s.add_argument("--date")
    s.add_argument("--no-input", action="store_true", help="不問辯題與隊名，直接留空")
    s.add_argument("--force", action="store_true")
    s.set_defaults(func=cmd_init)

    s = sub.add_parser("convert", help="轉檔")
    s.add_argument("package")
    s.add_argument("source")
    s.add_argument("--force", action="store_true")
    s.set_defaults(func=cmd_convert)

    s = sub.add_parser("transcribe", help="語音轉文字")
    s.add_argument("package")
    s.add_argument("--model", default="turbo", help="turbo、large 或 Hugging Face 模型名稱")
    s.add_argument("--out", help="輸出檔名，預設 transcript.json")
    s.set_defaults(func=cmd_transcribe)

    s = sub.add_parser("announce", help="找主席宣告")
    s.add_argument("package")
    s.add_argument("--transcript", default="transcript.json")
    s.set_defaults(func=cmd_announce)

    s = sub.add_parser("align", help="對齊賽制，產生 timeline.json")
    s.add_argument("package")
    s.add_argument("--transcript", default="transcript.json")
    s.set_defaults(func=cmd_align)

    s = sub.add_parser("comments", help="把教練意見的錄音轉成文字")
    s.add_argument("package")
    s.add_argument("--model", default="turbo")
    s.add_argument("--force", action="store_true", help="已經有文字的也重轉")
    s.set_defaults(func=cmd_comments)

    s = sub.add_parser("clean", help="過濾逐字稿裡的語音辨識幻覺（新的處理會自動過濾）")
    s.add_argument("package")
    s.set_defaults(func=cmd_clean)

    s = sub.add_parser("voice", help="第 2 層：用聲紋判斷自由辯論的換邊（需要 uv sync --group voice）")
    s.add_argument("package")
    s.set_defaults(func=cmd_voice)

    s = sub.add_parser("process", help="一個指令跑完：建立檢討包、轉檔、語音轉文字、對齊賽制")
    s.add_argument("source_file", help="練習賽紀錄（錄音或錄影）")
    s.add_argument("package", help="檢討包資料夾，例如 data/packages/2026-12-05")
    s.add_argument("--format", default="xuxi")
    s.add_argument("--model", default="turbo")
    s.add_argument("--topic")
    s.add_argument("--pro-team")
    s.add_argument("--con-team")
    s.add_argument("--no-input", action="store_true", help="不問辯題與隊名，直接留空")
    s.set_defaults(func=cmd_process)

    s = sub.add_parser("share", help="打包成一個 zip 交給教練")
    s.add_argument("package")
    s.add_argument("--out", help="放交付檔的資料夾，預設 data/outbox/")
    s.set_defaults(func=cmd_share)

    s = sub.add_parser("receive", help="收回教練交回的檢討包：意見與修正併進這邊")
    s.add_argument("package", help="這邊的檢討包")
    s.add_argument("source", help="教練交回的資料夾或 zip")
    s.set_defaults(func=cmd_receive)

    # AI 代理在對話裡檢查待確認（.claude/skills/review-room/SKILL.md）
    s = sub.add_parser("review-context", help="整理待確認環節的線索與逐字稿，給 AI 代理讀")
    s.add_argument("package")
    s.add_argument("--stage", action="append", help="只看這些環節（可重複）")
    s.add_argument("--all", action="store_true", help="所有環節都列出，不只待確認")
    s.set_defaults(func=cmd_review_context)

    s = sub.add_parser("set-stage", help="AI 代理修改或確認環節起點，依據記為 agent")
    s.add_argument("package")
    s.add_argument("stage_id")
    s.add_argument("--start", type=float, help="新的起點（秒）；不給就只確認")
    s.add_argument("--note", required=True, help="一句理由")
    s.add_argument("--sure", action="store_true", help="代理有把握：取消待確認；沒加就留給使用者確認")
    s.set_defaults(func=cmd_set_stage)

    args = p.parse_args(argv)
    args.func(args)


if __name__ == "__main__":
    main()
