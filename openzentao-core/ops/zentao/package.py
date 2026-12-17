"""Emit a reproducible bash installer containing exactly the reviewed PHP files."""
import base64
import hashlib
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
FILES = (
    "oztcore/access.php", "oztcore/projection-detail.php", "oztcore/projection.php", "oztcore/read.php",
    "my/ext/control/oztcore.php", "common/ext/config/oztcore.php",
)


def package():
    source = ROOT / "custom"
    if {p.relative_to(source).as_posix() for p in source.rglob("*.php")} != set(FILES):
        raise ValueError("unexpected extension contents")
    script = (ROOT / "switch.sh").read_bytes().replace(b"\r\n", b"\n")
    entries = []
    for name in FILES:
        path = source / name
        data = path.read_bytes().replace(b"\r\n", b"\n")
        if path.is_symlink() or not data.startswith(b"<?php\n") or b"\r" in data:
            raise ValueError("expected a regular LF PHP file")
        entries.append(b"DATA=" + base64.b64encode(data) + b" stage " +
                       name.encode() + b" " + hashlib.sha256(data).hexdigest().encode())
    if script.count(b"# PAYLOAD") != 1:
        raise ValueError("missing payload marker")
    return script.replace(b"# PAYLOAD", b"\n".join(entries))


if __name__ == "__main__":
    sys.stdout.buffer.write(package())
