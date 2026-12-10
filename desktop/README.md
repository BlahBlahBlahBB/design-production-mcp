# DPM Desktop QA

This document describes building the local QA app from the repository source. It does not describe or enable production MCP integration.

## Requirements

- macOS 15 or later; use a current macOS host for GUI QA.
- Swift 6 toolchain and macOS SDK, available through Xcode or Command Line Tools. Confirm with `swift --version` and `xcodebuild -version`.
- An explicitly provisioned, executable external Node binary for fixture lifecycle QA. The accepted QA setup uses the pinned Node release recorded in `desktop/runtime-bundle/node-runtime.json`; the app builder does not find Node through `PATH`, download it, or copy it into the app.

## Prepare local QA configuration

Copy the example to an ignored local file and create a writable evidence directory:

```sh
mkdir -p .codex-validation/logs
cp desktop/scripts/qa-config.env.example .codex-validation/qa-local.env
```

Edit `.codex-validation/qa-local.env`:

- Set `DPM_QA_NODE_PATH` to the canonical absolute path of the external Node executable.
- Set `DPM_QA_NODE_SHA256` to the executable's actual lowercase SHA256. Calculate it with `shasum -a 256 /path/to/node` and enter the digest in the local file. The build script verifies the digest; never weaken that check.
- Set `DPM_QA_QUIT_EVIDENCE_PATH` to a canonical absolute file path in a writable directory. The parent directory must already exist. The evidence file itself may be created by QA.

The local env file is ignored by Git. Keep personal paths and generated evidence out of versioned source and examples.

## Build the QA app

From the repository root, load the local values and invoke the versioned builder:

```sh
set -a
source .codex-validation/qa-local.env
set +a
desktop/scripts/build-qa-app.sh
```

The script builds the Runtime Host package and App Shell package, assembles resources and the plist, generates the resource digest list, signs the QA bundle, then verifies the signature and resources. It refuses to replace a target while a `DPMDesktop` process is running and preserves an existing valid app as a backup.

The resulting app is:

```text
.codex-validation/app-bundle/DPMDesktop.app
```

## Run the tests

The lifecycle integration tests require the explicit local Node path and SHA256 above. Missing configuration fails the test as an unmet precondition; the tests do not silently skip Node checks. Load the same local config, then run:

```sh
set -a
source .codex-validation/qa-local.env
set +a
swift test --package-path desktop/runtime-host --scratch-path .codex-validation/runtime-host
swift test --package-path desktop/app-shell --scratch-path .codex-validation/app-shell
```

To run one test by name, add `--filter TestName` to the corresponding `swift test` command. The Runtime Host tests use the fixture copied into the SwiftPM resource bundle through `Bundle.module`; the source fixture files remain available for fixture-specific tests.

## Scope and safety state

This is a recoverable QA engineering snapshot. The QA app is a native preview and fixture lifecycle harness. Formal MCP is not integrated, and the `.app` does not package or start the `dpm-runtime-host` executable as its MCP runtime.

The GIT-03 CLI integration evidence verifies the ordinary SIGINT and SIGTERM shutdown paths, including repeated signals, with an inert child process. It does not establish continued process ownership if the child still cannot be confirmed exited after SIGKILL and the CLI itself terminates. In that case a failure report is not evidence that cleanup completed. Do not treat this snapshot or its test results as permission to open or release a production Runtime.

Formal safety gates remain in force: J4 is BLOCKED; J5–J7 are NOT ACCEPTED; HANDOFF_BLOCKED; RECOVERY_PROOF_BLOCKED; FORMAL_INTEGRATION_NOT_READY.
