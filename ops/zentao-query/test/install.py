"""Disposable native 22.6 container. No database, ports, network or host mounts."""
import hashlib
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
IMAGE = "sha256:01fe3eeaa4c174c12bcbd3a6a969bf7bc4283c2adc5ab0c6f64fd69dc38e3204"
CUSTOM = "/apps/zentao/extension/custom"
TARGET = CUSTOM + "/bztquery/read.php"


def run(*args, **kwargs):
    return subprocess.run(args, capture_output=True, check=True, timeout=45, **kwargs).stdout


def exercise():
    bundle = run(sys.executable, str(ROOT / "package.py"))
    assert bundle == run(sys.executable, str(ROOT / "package.py"))
    for cycle in range(2):
        cid = run("docker", "run", "--rm", "-d", "--network", "none", "--label",
                  "bzt.test=extension", "--entrypoint", "sleep", IMAGE, "300").decode().strip()
        try:
            def operation(mode, passes=True, content=bundle):
                result = subprocess.run(["docker", "exec", "-i", cid, "bash", "-s", "--", mode],
                                        input=content, capture_output=True, timeout=25)
                if (result.returncode == 0) != passes:
                    raise AssertionError((mode, result.stdout[-200:], result.stderr[-400:]))
                return result.stdout

            def inside(*args):
                return run("docker", "exec", cid, *args)

            original = inside("sha256sum", CUSTOM + "/index.html")
            assert b"absent" in operation("check")
            if cycle == 0:
                operation("verify", False)
                inside("ln", "-s", "/tmp", CUSTOM + "/bztquery")
                operation("install", False)
                inside("unlink", CUSTOM + "/bztquery")
                operation("install", False, bundle.replace(b"DATA=", b"DATA=broken", 1))
                assert b"absent" in operation("check")
            operation("install")
            operation("verify")
            operation("install", False)
            assert hashlib.sha256(inside("cat", TARGET)).digest() == hashlib.sha256(
                (ROOT / "extension/custom/bztquery/read.php").read_bytes()).digest()
            if cycle == 0:
                inside("sh", "-ec", 'printf x >> "$1"', "--", TARGET)
                operation("rollback", False)
                inside("truncate", "-s", "-1", TARGET)
                operation("verify")
            operation("rollback")
            assert b"absent" in operation("check")
            assert original == inside("sha256sum", CUSTOM + "/index.html")
        finally:
            run("docker", "stop", "-t", "1", cid)
    print("PASS install, reject drift, rollback, recreate and recover")


if __name__ == "__main__":
    exercise()
