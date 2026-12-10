"""Build and run only disposable, signed identity fixtures. No HTTP listener."""
import hashlib
import json
import os
from pathlib import Path
import plistlib
import re
import selectors
import shutil
import stat
import subprocess
import sys
import tempfile
import uuid


def digest(file):
    return hashlib.sha256(file.read_bytes()).hexdigest()


def run(*args):
    result = subprocess.run(args, text=True, capture_output=True, timeout=90)
    if result.returncode:
        raise AssertionError((args, result.returncode, result.stdout, result.stderr))
    return result.stdout


def runtime_digest(root):
    h = hashlib.sha256()
    for p in sorted(root.rglob("*")):
        relative = p.relative_to(root).as_posix()
        if relative == "runtime-manifest.json":
            continue
        if p.is_dir():
            h.update(f"D {relative}\n".encode())
        else:
            h.update(f"F {relative} {stat.S_IMODE(p.stat().st_mode)}\n".encode())
            h.update(p.read_bytes())
    return h.hexdigest()


def fixture(root, name, probe, node, build, *, wrong_node=False, wrong_tree=False, wrong_path=False):
    app = root / f"{name}.app"
    contents = app / "Contents"
    desktop = contents / "MacOS" / "SignedBundleProbe"
    desktop.parent.mkdir(parents=True)
    shutil.copy2(probe, desktop)
    resources = contents / "Resources"
    runtime = resources / "DPMRuntime"
    child = runtime / "node/bin/node"
    child.parent.mkdir(parents=True)
    shutil.copy2(node, child)
    run("/usr/bin/codesign", "--force", "--sign", "-", child)
    run("/usr/bin/codesign", "--verify", "--strict", child)
    if wrong_path:
        shutil.copy2(child, child.with_name("path-probe"))
    payload = runtime / "app/dist/src/mcp/http.js"
    payload.parent.mkdir(parents=True)
    payload.write_text("// inert fixture\n")
    pre = digest(desktop)
    bundle_id = "invalid.example.dpm.signed-fixture"
    domain = "qa-candidate"
    source = "a" * 64
    node_hash = "b" * 64 if wrong_node else digest(child)
    tree_hash = "c" * 64 if wrong_tree else runtime_digest(runtime)
    (runtime / "runtime-manifest.json").write_text(json.dumps(
        dict(buildId=build, runtimeDomain=domain, sourceIdentitySHA256=source,
             runtimeContentSHA256=tree_hash, nodeBinarySHA256=node_hash)))
    embedded = resources / "BuildIdentity.json"
    embedded.write_text(json.dumps(dict(
        buildId=build, sourceFingerprint=source, runtimeDomain=domain,
        buildProducts=dict(bundleIdentifier=bundle_id, desktopPreSigningSHA256=pre,
                           nodeExecutableSHA256=node_hash, runtimeContentSHA256=tree_hash))))
    (contents / "Info.plist").write_bytes(plistlib.dumps(dict(
        CFBundleExecutable=desktop.name, CFBundleIdentifier=bundle_id, CFBundleName="SignedBundleProbe",
        CFBundleVersion="1", CFBundlePackageType="APPL", DPMBuildID=build,
        DPMRuntimeDomain=domain, DPMSourceIdentitySHA256=source)))
    run("/usr/bin/codesign", "--force", "--sign", "-", str(app))
    run("/usr/bin/codesign", "--verify", "--deep", "--strict", str(app))
    return app, desktop, embedded, pre


def expected_failure(desktop, mode, build, code):
    error = subprocess.run([desktop, mode, build], capture_output=True, text=True, timeout=30,
                           env={**os.environ, "DPM_TEST_SECRET": "synthetic-F2-secret-only"})
    assert error.returncode == 20 and error.stdout.strip() == code, (mode, error.returncode, error.stdout, error.stderr)
    assert "synthetic-F2-secret-only" not in error.stderr
    return error


def main(node):
    tests = Path(__file__).resolve().parent
    host = tests.parent
    verifier = host / "Sources/DPMRuntimeHostCore/RuntimeProcessIdentity.swift"
    identity_tool = host.parent / "scripts/artifact-identity.mjs"
    build = str(uuid.uuid4())
    with tempfile.TemporaryDirectory(prefix="dpm-f2-signed-", dir="/private/tmp") as tmp:
        root = Path(tmp)
        main_swift = root / "main.swift"
        shutil.copy2(tests / "SignedBundleProbe.swift", main_swift)
        probe = root / "probe"
        run("/usr/bin/swiftc", "-module-cache-path", root / "modules", "-o", probe, verifier, main_swift)
        app, desktop, embedded, pre = fixture(root, "good", probe, node, build)
        post = digest(desktop)
        assert pre != post, "legacy whole-file comparison did not distinguish signing"
        print("F01 PASS Desktop digest changed after the outer signature", flush=True)

        value = json.loads(run(desktop, "normal", build))
        assert value["buildID"] == build and value["desktopExecutableSHA256"] == post
        assert Path(value["bundlePath"]).samefile(app)
        assert Path(value["desktopExecutablePath"]).samefile(desktop)
        assert re.fullmatch(r"[0-9a-f]{40}", value["desktopCodeDirectoryHash"])
        assert value["nodeExecutableSHA256"] == digest(app / "Contents/Resources/DPMRuntime/node/bin/node")
        print("F02 PASS real signed full capture and PID/PPID/Run ID assertions", flush=True)
        print("F03 PASS live signature, resource seal and Desktop CDHash returned", flush=True)

        saved = embedded.read_bytes()
        embedded.write_bytes(saved + b" ")
        expected_failure(desktop, "normal", build, "BUILD_MANIFEST_SEAL_INVALID")
        embedded.write_bytes(saved)
        print("F04 PASS semantically identical tampered manifest rejected", flush=True)

        # Replace the file at the running process's identical bundle path with
        # a second valid signature. The launched vnode remains the original.
        alternate = root / "alternate.app"
        shutil.copytree(app, alternate)
        run("/usr/bin/codesign", "--force", "--sign", "-", "--identifier", "invalid.example.dpm.alternate", alternate)
        with subprocess.Popen([desktop, "replace", build], stdin=subprocess.PIPE,
                              stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True) as live:
            try:
                with selectors.DefaultSelector() as sel:
                    sel.register(live.stdout, selectors.EVENT_READ)
                    assert sel.select(10) and live.stdout.readline().strip() == "SWAP_READY"
                os.replace(alternate / desktop.relative_to(app), desktop)
                seal = Path("Contents/_CodeSignature/CodeResources")
                os.replace(alternate / seal, app / seal)
                run("/usr/bin/codesign", "--verify", "--deep", "--strict", app)
                out, err = live.communicate("continue\n", timeout=30)
                assert live.returncode == 20 and out.strip() == "DESKTOP_CODE_IDENTITY_INVALID", (live.returncode, out, err)
            finally:
                if live.poll() is None:
                    live.terminate()
                    live.communicate(timeout=10)
        app, desktop, embedded, pre = fixture(root, "next", probe, node, build)
        print("F05 PASS same-path replacement with valid disk signature rejected", flush=True)

        _, wrong_path, _, _ = fixture(root, "bad-path", probe, node, build, wrong_path=True)
        expected_failure(wrong_path, "path", build, "PROCESS_PATH_MISMATCH")
        print("F06 PASS incorrect Node path rejected", flush=True)
        expected_failure(desktop, "parent", build, "PROCESS_PARENT_MISMATCH")
        print("F07 PASS incorrect actual PPID rejected", flush=True)
        _, bad_node, _, _ = fixture(root, "bad-node", probe, node, build, wrong_node=True)
        expected_failure(bad_node, "normal", build, "NODE_EXECUTABLE_DIGEST_MISMATCH")
        print("F08 PASS signed but inconsistent Node digest rejected", flush=True)
        _, bad_tree, _, _ = fixture(root, "bad-tree", probe, node, build, wrong_tree=True)
        expected_failure(bad_tree, "normal", build, "RUNTIME_TREE_IDENTITY_INVALID")
        print("F09 PASS signed but inconsistent Runtime tree rejected", flush=True)
        for wrong in ("", str(uuid.uuid4())):
            expected_failure(desktop, "normal", wrong, "EMBEDDED_BUILD_IDENTITY_INVALID")
        print("F10 PASS missing and wrong Build IDs rejected", flush=True)
        failure = expected_failure(desktop, "unavailable", build, "PROCESS_IDENTITY_UNAVAILABLE")
        assert failure.stdout.splitlines() == ["PROCESS_IDENTITY_UNAVAILABLE"]
        print("F11 PASS unavailable identity cannot return fixture readiness evidence", flush=True)

        external = root / "external.json"
        run(node, identity_tool, "app", app, external)
        final = json.loads(external.read_text())
        assert final["desktopExecutable"]["sha256"] == digest(desktop)
        assert final["nodeExecutable"]["sha256"] == digest(app / "Contents/Resources/DPMRuntime/node/bin/node")
        assert final["appBundle"]["deterministicTreeSHA256"]
        assert final["signature"]["verified"] and final["buildId"] == build
        assert not (app / external.name).exists()
        run("/usr/bin/codesign", "--verify", "--deep", "--strict", app)
        print("F12 PASS external manifest measured after final signing", flush=True)
        assert failure.stderr == ""
        print("F13 PASS error output only contains the fixed code and no synthetic secret", flush=True)


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve(strict=True))
