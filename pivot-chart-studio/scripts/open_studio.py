"""Build a portable, offline chart studio, optionally preloaded with a workbook."""
import argparse
import base64
import json
from pathlib import Path

ASSETS = Path(__file__).resolve().parents[1] / "assets"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", type=Path)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    if args.output.suffix.lower() != ".html":
        parser.error("输出文件须使用 .html 扩展名")
    embedded = None
    if args.input:
        if args.input.suffix.lower() not in {".xlsx", ".csv"}:
            parser.error("请选择 .xlsx 或 .csv 文件")
        embedded = {"name": args.input.name, "base64": base64.b64encode(args.input.read_bytes()).decode("ascii")}
    page = (ASSETS / "studio.html").read_text(encoding="utf-8")
    for filename in ("vendor/excel.min.js", "vendor/chart.min.js", "pivot.js", "studio.js"):
        script = (ASSETS / filename).read_text(encoding="utf-8")
        page = page.replace(f'<script src="{filename}"></script>', '<script>\n' + script + '\n</script>')
    licenses = "\n\n".join(f.read_text(encoding="utf-8") for f in sorted((ASSETS / "vendor").glob("*.LICENSE")))
    page = page.replace("<!--LIBRARY_NOTICES-->", "<!--\n" + licenses.replace("--", "—") + "\n-->")
    page = page.replace("/*INITIAL_FILE*/null", json.dumps(embedded, ensure_ascii=True).replace("<", "\\u003c"))
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with args.output.open("x", encoding="utf-8") as target:
        target.write(page)
    print(args.output.resolve())


if __name__ == "__main__":
    main()
