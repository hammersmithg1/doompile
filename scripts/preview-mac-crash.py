"""Extract symbols for the failing preview app, without copying a system report."""

import json
from pathlib import Path
import sys


def stack(report):
    if report.get("bundleInfo", {}).get("CFBundleIdentifier") != "app.doompile.macos":
        return None
    thread = next((t for t in report["threads"] if t.get("triggered")), None)
    if thread is None:
        thread = report["threads"][report["faultingThread"]]
    frames = thread["frames"]
    lines = [f'{report["exception"]["type"]} {report["exception"].get("signal", "")} ({len(frames)} frames)']
    for i, frame in enumerate(frames):
        if 160 <= i < len(frames) - 48:
            continue
        image = report["usedImages"][frame["imageIndex"]]
        name = Path(image.get("name") or "?").name
        symbol = frame.get("symbol", "")[:300]
        lines.append(f'{i} {name} +{frame.get("imageOffset", 0)} {symbol}')
    return "\n".join(lines)


def collect(output):
    reports = Path.home() / "Library/Logs/DiagnosticReports"
    log = (output / "test.log").stat()
    started = getattr(log, "st_birthtime", log.st_mtime - 12 * 60)
    results = []
    for path in reports.glob("Doompile-*.ips"):
        try:
            if path.is_symlink() or path.stat().st_mtime < started:
                continue
            _, body = path.read_text().split("\n", 1)
            trace = stack(json.loads(body))
        except (OSError, ValueError, KeyError, TypeError, IndexError):
            continue
        if trace:
            results.append(trace)
    if results:
        (output / "mac-crash.log").write_text("\n\n".join(results) + "\n")


if __name__ == "__main__":
    collect(Path(sys.argv[1]))
