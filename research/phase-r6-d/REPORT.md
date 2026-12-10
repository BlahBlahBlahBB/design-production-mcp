# R6-D Unified Product Build & Integration Freeze

## Outcome

R6-D was built from R6-C (`4523c087fa035d912cf43e89f909d0c51b1f4844`) in the isolated branch `codex/r6-d-unified-build`. Candidate builds and required automated/protocol checks completed. The local freeze commit is recorded below; no public release, push, formal App replacement, WorkBuddy upload, or real Illustrator design-file operation occurred.

## Required fields

R6_C_BASELINE_PRESERVED=YES (`4523c087fa035d912cf43e89f909d0c51b1f4844`)
DESKTOP_CANDIDATE_VERSION=1.1.0
DESKTOP_BUILD_NUMBER=9 (monotonically above Build 8)
RUNTIME_CANDIDATE_VERSION=0.6.0
MCP_SERVER_INFO_VERSION=0.6.0

NODE_TEST_RESULTS=467/467 passed; 0 skipped
ORIGINAL_467_REGRESSION_RESULTS=467/467 passed
RUNTIME_HOST_TEST_RESULTS=62/62 passed
DESKTOP_TEST_RESULTS=24/24 passed

PUBLIC_TOOL_COUNT=97
SCHEMA_DIFF=none; stdio/HTTP input schema parity passed
RUNTIME_BUILD=PASS; TypeScript compiled and Runtime manifest generated from R6-D candidate source
DESKTOP_BUILD=PASS; Host release build PASS
CANDIDATE_APP_ASSEMBLY=PASS; fresh Desktop and Host binaries plus candidate Runtime assembled; app identity and deep code signature verification passed (ad-hoc)
CANDIDATE_APP_PATH=artifacts/r6d-candidate-final/DPM Desktop.app
CANDIDATE_ZIP_PATH=artifacts/r6d-candidate-final/DPM-Desktop-1.1.0-Build-9-macOS-arm64.zip
NPM_TARBALL_PATH=artifacts/r6d-candidate/design-production-mcp-0.6.0.tgz
EMBEDDED_RUNTIME_IDENTITY=buildId `23937819-cf9e-4b62-95d1-18231639fa49`; Runtime content SHA-256 `c53d1d14d1309625b8ef9688789adfa5e9ecbc0bd6abe32972069b490c0a0d0a`; source-input SHA-256 `c705e059375d56f5a7d48994c5751423b179f2f5c2fe6636f71cb8815e6086ad`
RUNNING_RUNTIME_IDENTITY=actual embedded Node child under candidate App; executable SHA-256 `43aa9baf363e1e1ede7f7e4dd16e175793312d8ef0abd7b10868ba2ba3fe27f1`; two actual launcher generations observed
HTTP_STDIO_PARITY=PASS_97_SCHEMAS; HTTP bearer auth enforced (missing/wrong rejected); invalid Origin rejected; streamed 64 MiB+1 body rejected 413; two-session isolation passed; raw safety parameters rejected; no implicit grant; UNKNOWN persisted across process restart
UNKNOWN_PERSISTENCE=PASS in actual embedded Runtime protocol QA
NPM_CLI_QA=PASS; packed 0.6.0 tarball installed in isolated directory with lifecycle scripts disabled; actual CLI stdio initialize/tools/list returned serverInfo 0.6.0 and 97 tools
ARTIFACT_HASHES=see `artifact-manifest.json`; App executable SHA-256 `975a8359559976d0b5039850fc6954dea85c501cb5ed994efe70450ae079f90d`; ZIP SHA-256 `4cb52a1c8c1760e9a6517b6781177335f7d3d7e1c06f569410d1f857e80f6599`; npm TGZ SHA-256 `2394f2a503c68e98179fdacfff8b5f2c212fa407b747618129bd2fa311a5d62a`; TGZ SHA-512 integrity `sha512-z2BaFRNhtOD4LLuqkUGC2iGQDwt1UiwDqdGdrx0VOsOpc9kVFgofczSuFBU+cBZ64a65BLuYYM3d2aKjSoKetA==`

PARALLEL_WORK_PRESERVED=YES; only R6-D isolated worktree changed; main workspace and prior R5/R6 branches were not modified
JEV_REVIEW_STATUS=UNAVAILABLE; one sanitized final request returned HTTP 422. No repeated calls. Prior R6-C review is not represented as an R6-D review.
R7_QA_PLAN=see `R7-QA-CHECKLIST.md`; all real GUI/Illustrator tasks remain NOT_TESTED in this phase
CODEX_QUOTA_CONSUMPTION=UNKNOWN (not exposed by execution tools)
R6_D_COMMIT=<filled after local commit>
READY_FOR_R7=YES, as a candidate QA handoff; Jev endpoint was unavailable and must not be read as approval
READY_FOR_PRODUCT_RELEASE=NO

## Version and build provenance

Version metadata was aligned across root `package.json`, root lockfile, MCP `serverInfo`, Desktop `Info.plist`, Desktop build metadata, Runtime manifest and CLI package. Candidate manifest reports `originalVersion=v0.6.0`, source/base commit R6-C, candidate source-input hash above, Runtime distribution hashes and Node binary hash. The Runtime is compiled and assembled from this candidate tree; no historical `dist` or old Runtime pin was used.

The Desktop build number is 9, incrementing the prior Build 8 sequence. Bundle identifier/runtime domain remain the isolated QA identity already used by the accepted product build contract. The App was ad-hoc signed and verified locally; it is not a notarized or distributable public release.

An offline Sparkle build dependency was unavailable through the initial SwiftPM fetch in this environment. To complete the local candidate build without modifying repository dependency sources, the already verified R6-B Sparkle binary was reused through the narrowly scoped input-identity verifier. It checks all 55 Desktop/Host source files against the reusable signed shell build identity (55 match, 0 mismatch). The final candidate App contains a freshly compiled Desktop binary, freshly built Host and current Runtime; only the Sparkle framework binary was reused. The final App signature and artifact identity were revalidated after assembly.

The App build identity captures the source-input fingerprint at build time. Research/evidence files added after artifact construction are not Runtime build inputs. No production source was changed after candidate assembly.

## Integrated product and protocol checks

The candidate Runtime exposes the unchanged 97 tools. Actual candidate App embedded Runtime protocol checks passed stdio initialize and HTTP initialize, tool/schema parity, auth rejection, body limit enforcement, two-session isolation, UNKNOWN persistence across restart, and runtime child executable identity. These checks made no native Illustrator dispatches and opened no design files; they do not substitute for R7 real GUI/Illustrator validation.

The npm candidate TGZ was packed with scripts disabled and invoked from an isolated install with the bundled/validated Node executable in PATH. MCP initialize and tools/list succeeded with serverInfo 0.6.0 and 97 tools.

Regression logs are in `evidence/`. Results: Node 467/467, Runtime Host 62/62, Desktop 24/24. No tests were removed or skipped. `git diff --check` passed before commit.

## Known limits

- Jev 1.14.0 final review was attempted once with sanitized technical facts but returned HTTP 422; status is UNAVAILABLE.
- Real Desktop GUI startup, Codex client interaction, Illustrator operations, 145-object batch, Smart Text, save/export/preview, failure/recovery UX, large-text performance, and upgrade compatibility remain for R7.
- Existing known product limitations remain: Adobe underline/strike behavior, Native Stall, font-embedding dialog, UNKNOWN manual recovery UX, public bound-layout unsupported, real batch performance not measured in R6-D, Windows/WorkBuddy unverified.
- No release signing/notarization or public distribution was performed.

## Preserved evidence

- `integration.patch.gz`: complete source/build-script/metadata diff from R6-C (research evidence excluded from the patch itself).
- `artifact-manifest.json`: candidate versions, build identity and artifact hashes.
- `evidence/`: test logs, actual embedded Runtime protocol JSON, candidate app identity, and build logs.
- `jev-review.json`: sanitized one-call failure response.
- `R7-QA-CHECKLIST.md`: executable next-stage test plan.
