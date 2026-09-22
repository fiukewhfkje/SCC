#!/usr/bin/env python3
"""Check the shared WidgetKit container contract without a Watch simulator.

This intentionally checks the current single-Group layout. A structural refactor
must update this guard and repeat physical Watch QA; it is not a Swift parser or
a substitute for rendering on a device.
"""

import argparse
from pathlib import Path
import re
import sys


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--source", type=Path,
        default=Path(__file__).parent / "SCCCaptureComplication/SCCCaptureComplication.swift",
    )
    source = parser.parse_args().source.read_text()
    # Require the modifier on the outer Group, not just one family branch.
    # Comments cannot satisfy the check, and either spaces or tabs are allowed.
    group = re.search(r"^(?P<indent>[ \t]+)Group \{\s*$", source, re.MULTILINE)
    if group:
        indent = re.escape(group["indent"])
        shared_background = re.search(
            rf"^{indent}\}}\n(?:{indent}//[^\n]*\n)*"
            rf"{indent}\.containerBackground\(for:\s*\.widget\)\s*\{{",
            source[group.end():], re.MULTILINE,
        )
        if shared_background:
            print("PASS: all complication families share an explicit WidgetKit container background")
            return 0
    print(
        "FAIL: the outer complication Group must declare containerBackground(for: .widget). "
        "Without it, WidgetKit can replace the icon with a development warning. "
        "AccessoryWidgetBackground alone does not satisfy this contract.",
        file=sys.stderr,
    )
    return 1


if __name__ == "__main__":
    sys.exit(main())
