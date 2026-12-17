"""Emit a reproducible bash installer containing exactly the reviewed PHP files."""
import base64
import hashlib
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
FILES = (
    "bztquery/access.php", "bztquery/catalog.php", "bztquery/stories.php",
    "bztquery/tasks.php", "bztquery/quality.php", "bztquery/activity.php", "bztquery/read.php",
    "my/ext/control/bztquery.php", "my/ext/control/bztcollect.php",
    "common/ext/config/bztquery.php",
)


def package():
    source = ROOT / "extension/custom"
    if {p.relative_to(source).as_posix() for p in source.rglob("*.php")} != set(FILES):
        raise ValueError("unexpected extension contents")
    script = (ROOT / "switch.sh").read_bytes()
    entries = []
    for name in FILES:
        path = source / name
        data = path.read_bytes()
        if path.is_symlink() or not data.startswith(b"<?php\n") or b"\r" in data:
            raise ValueError("expected a regular LF PHP file")
        entries.append(b"DATA=" + base64.b64encode(data) + b" stage " +
                       name.encode() + b" " + hashlib.sha256(data).hexdigest().encode())
    if script.count(b"# PAYLOAD") != 1:
        raise ValueError("missing payload marker")
    return script.replace(b"# PAYLOAD", b"\n".join(entries))


if __name__ == "__main__":
    sys.stdout.buffer.write(package())
