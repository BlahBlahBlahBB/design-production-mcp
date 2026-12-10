"""Fail packaging if any distributed file includes a machine path or private data."""
import os
import pathlib
import re
import sys

app = pathlib.Path(sys.argv[1])
roots = tuple(os.fsencode(p) for p in sys.argv[2:] if p)
machine_path = re.compile(rb"/Users/[^/\s\x00]+/|/(?:private/)?tmp/dpm[-_][^/\s\x00]+/")
find_up_examples = {
    "Contents/Resources/DPMRuntime/app/node_modules/find-up/index.d.ts",
    "Contents/Resources/DPMRuntime/app/node_modules/find-up/readme.md",
}
for file in app.rglob("*"):
    relative = file.relative_to(app)
    if file.is_symlink():
        if not file.resolve(strict=True).is_relative_to(app):
            raise SystemExit(f"External symlink in bundle: {relative}")
        continue
    if not file.is_file():
        continue
    if file.suffix.lower() in {".ai", ".psd", ".sketch", ".keychain-db", ".p12", ".pfx"} or file.name in {
        ".env", "auth.json", "config.toml", "calls.jsonl", "ledger.jsonl",
    }:
        raise SystemExit(f"Private file type in bundle: {relative}")
    content = file.read_bytes()
    # The pinned find-up package illustrates its API with its author's public sample path.
    paths = list(machine_path.finditer(content))
    if relative.as_posix() in find_up_examples:
        paths = [path for path in paths if path.group() != b"/Users/sindresorhus/"]
    if relative.as_posix() == "Contents/Resources/DPMRuntime/node/bin/node":
        # The pinned Node binary records this upstream build-worker prefix.
        paths = [path for path in paths if not content.startswith(b"/Users/admin/build/ws/", path.start())]
    if any(root in content for root in roots) or paths:
        raise SystemExit(f"Host path in bundle: {relative}")
    if re.search(
        rb"gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}"
        rb"|-----BEGIN (?:RSA |EC |OPENSSH |ENCRYPTED )?PRIVATE KEY-----\r?\n[A-Za-z0-9+/]{16,}",
        content,
    ):
        raise SystemExit(f"Credential pattern in bundle: {relative}")
