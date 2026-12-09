"""指令列：drr init / convert / transcribe / process。"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

from .package import Package, load_format, write_json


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

    args = p.parse_args(argv)
    args.func(args)


if __name__ == "__main__":
    main()
