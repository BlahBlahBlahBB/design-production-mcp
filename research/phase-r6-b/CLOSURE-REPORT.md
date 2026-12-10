# R6-B Closure — Published General Path & Runtime Assembly

2026-12-10 (Asia/Shanghai). This report supersedes the readiness decision in the preserved original REPORT.md. **READY_FOR_R6_C=YES for the general Illustrator MCP intermediate candidate. READY_FOR_PRODUCT_RELEASE=NO.** FIX-03 remains reserved for R6-C.

## Product decision corrected by the user

The initially proposed global Operator Scope UI and global switch to the recovered Product Factory were stopped. No authorization UI, default grant, new business licence mechanism, or globally forced managed mode was added.

| Surface | Actual source contract | Final candidate |
|---|---|---|
| Public Build 8 Desktop | `ProductAdapter/product-http-launcher.mjs` authenticates Bearer and loopback headers, then calls `startOriginalHttp` with ordinary `createDesignProductionMcpServer` | Same user path, now embedding the current integrated Core |
| General Illustrator MCP | 97 tools through the R5 coordinator, document target/object provenance rules, persistent UNKNOWN/PARTIAL handling and existing managed-session MASTER protection | Retained; no MASTER/work-copy selection required for every ordinary design operation |
| Recovered managed production factory | `productSessionFactory`/`startProductHttpMcpServer` plus ProductAuthorizationRegistry and exact Operator Scope. Its allowed workflow is document read, verified work copy, a preapproved object opacity edit, save and exports | Preserved separately and fail closed; not globally enabled, no bypass of its grant requirements |
| Logs and history | The published generic launcher did not invoke the managed ProductHistory/admission factory. Core execution state is active on the new general path; managed immutable history/guard modules belong to the separate workflow | No history was cleared or migrated. Managed history is not misrepresented as globally active in Build 8 or in this candidate |

Evidence is the exact Build 8 launcher call site and the narrow allow-list/scope code, not module filenames or repository dates. The generic path does not obtain an implicit full-scope grant: it does not enter that separate authorization model. Existing `create_work_copy`/managed sessions retain their own verified-copy and MASTER protections. This does not claim that arbitrary raw Core writes require a global MASTER policy.

Jev performed one architecture countercheck after this user correction: retaining the actual generic path was adequate (probability 0.85); retaining scoped authorization specifically for the managed factory was adequate (0.97). The final, completed candidate was independently reviewed later, not approved using the prior incomplete-candidate response.

## Source binding and assembled artifact

The builder no longer archives d55d3ba or accepts a different historical Runtime checkout. It requires the current repository as source, copies its actual TypeScript/JSX/tests/types/bin and lockfile into fresh staging, installs lockfile dependencies with lifecycle scripts disabled, compiles clean output, and embeds that output. Historical dist is not used. The launcher no longer pins the old source commit; launcher/App agree on the candidate source digest, and the App retains its signed manifest, Node digest and Runtime tree verifier.

The existing builder and manifest layout were reused. Dirty-source identity explicitly distinguishes the Git base from the exact input snapshot. The source revision is **8aa446811ee2257d4efad8502e89049680d84b65**, `sourceDirty=true`; the source digest, not the Git base alone, identifies this build. Verification against the final working source covered 307 relevant input files with **zero mismatches**. New Closure QA scripts/reports are external evidence, not silently added build inputs.

| Identity | Value |
|---|---|
| Build ID | `12f09efb-821a-47bb-a49d-38251f092495` |
| Exact source input SHA-256 | `2556cce4ea4477e7ada4f919cc10cf6a969bdd1ac3221178be9b24b483f1080a` |
| Embedded Runtime content SHA-256 | `57871d497742202743f7dbc618254bf2fef0b3010f14bc500775874498e77958` |
| Complete signed App tree SHA-256 | `45f1ef1a6e09425500554ddaaa22083be813967fe5e046d367b637ea48c0ec17` |
| Persistent candidate | `artifacts/r6b-closure-final/DPM Desktop.app` in the R6-B worktree |
| Runtime HTTP entry | Embedded ProductAdapter launcher → current Core `app/dist/src/mcp/server.js` |
| CLI | Embedded `app/bin/illustrator-mcp.mjs` → compiled `stdio.js` |

App metadata remains 1.0.4 / build 8; source package metadata remains 0.5.0 and existing MCP serverInfo remains 0.3.1. These are separate legacy fields, not a claim of a newly published version. Version harmonization remains outside this task. The build identity is the UUID plus sealed input/output digests.

A dependency network preparation attempt stalled; the build then used existing cache content, with 23 missing blobs copied only after checking their lockfile SHA-512 integrity. Offline `npm ci --ignore-scripts` succeeded. No unknown lifecycle was executed. The known stalled npm process was identified by its isolated cwd and terminated. The builder's public-bundle privacy scan and deep strict ad-hoc signature verification passed. No installed App or production state was replaced.

## Real candidate validation

`closure-evidence/r6b-assembled-qa.json` records runs of the **actual Node, launcher, compiled Runtime and CLI inside the assembled App**, on temporary ports with private HOME/tmp/state and test credentials. This is production-handler protocol QA, not a replacement Core mock.

Verified on two successive child generations, sharing an intentionally seeded isolated UNKNOWN record:

- Valid Bearer initialize and tools/list, missing/invalid Bearer 401, invalid Origin 403.
- Actual final launcher rejects both declared 64 MiB+1 and a genuinely streamed 64 MiB+1 body with 413. No source-replaced lower-cap fixture is used as final evidence.
- Two distinct MCP session IDs; both keep the same Core UNKNOWN protection.
- Raw unsupported `document_target` and `object_references` reach the R5 rejection boundary rather than being silently stripped by the SDK.
- Ordinary clients cannot call a grant tool. No such public tool exists, and no grant is installed at startup.
- A seeded Core UNKNOWN blocks `undo` before native dispatch in both sessions; `illustrator_status` returns truthful read-only blocked-state information. The persistent record is byte-for-byte unchanged after calls and restart.
- Stdio initialize/tools/list through the embedded CLI exactly matches HTTP's 97 names and input schemas.
- Control stdin EOF drains and exits with code 0; no native operation is forcibly interrupted.

A separate Swift QA test compiled against the actual Host library starts the same assembled Runtime via `Process`, uses the existing private start pipe, validates OS PID/parent/executable identity with `RuntimeProcessIdentityVerifier.inspectChild`, and verifies clean EOF shutdown. It passed. It does not claim that the Desktop GUI was launched or that `capture(...bundle:.main)` was exercised in a running App. GUI and real Illustrator QA remain NOT_TESTED, and no native dispatch/design file was used.

The negative build-identity test confirms a launcher lacking a source digest exits before importing a Runtime. Manifests, exact test harnesses, original failure logs and final results are preserved.

## Audit module closure

Targeted searches of the saved source tree, matching Git history and related QA resources did not recover the original RuntimeStateAccessAudit. A minimum real implementation was therefore added at `desktop/runtime-bundle/runtime-state-audit.mjs` from the existing test contract.

It validates configuration, resolves actual paths, rejects outside-root targets and symlink aliases before the callback, serializes explicit audited operations and fsyncs begin/complete/failed JSONL records containing only root-relative target paths. Operations execute real filesystem callbacks; thrown errors remain errors. Negative tests exercise outside paths, aliases, callback failure and real file creation. The original Swift Host test inspects actual audit rows and actual files and now passes unchanged.

This is a scoped explicit-operation audit helper, not a sandbox, a race-proof global filesystem monitor, or proof that all Runtime I/O is intercepted. The helper's real path is supplied to the existing test environment. No empty mock, fixed PASS, deleted assertion or skipped test was used.

The recovered QA-only read contract also contained a historical personal absolute path that would fail the existing bundle privacy check. It now requires an explicit trusted `DPM_QA_READONLY_DOCUMENT` path and still checks the fixed QA filename. Without that private QA configuration it fails closed. It is not enabled on the generic launcher and does not change public tool schemas.

## Evidence and regression results

| Module / level | Final result |
|---|---|
| Core | Original 402/402 retained and passing |
| Existing Product | 19/19 passing; includes scoped authorization/history/HTTP tests, not a global deployment claim |
| Integration | Existing 2/2 passing: true process exit receipt and same-stage assertion. Combined Node suite 423/423, no skips |
| Runtime Host | Original 62/62 passing with the genuine audit helper |
| Desktop | Original 24/24 passing; production-flag App build passed during assembly |
| Additional audit | 1 real filesystem/negative-case test passed |
| Additional actual Host/candidate | 1 Swift candidate process/control/identity/drain test passed |
| Additional assembly identity negative | Missing digest refused before Runtime import |
| Final actual product protocol | Passed as described above; 97 descriptors parity |

The generic path does not enter managed NativeReceipt tracking, so no managed wait is added there. A separate Node transport fixture measured medians 25.3775 ms (generic) and 25.48025 ms (tracked), difference 0.10275 ms over ten alternating samples per mode. This is fixture timing with process scheduling noise, **not Illustrator performance evidence**. Actual candidate tools/list medians were 7.5025 and 7.3926 ms; they contain no native call. Existing core tests retain nonzero-exit, UNKNOWN, PARTIAL, document/provenance and MASTER evidence. The managed receipt bridge never substitutes a final envelope for successful process exit and retains original Core PARTIAL/UNKNOWN responses plus `dpm.productAdmission`.

Core persistent state and managed ProductHistory/CoreWriteJournal retain their different scopes and recovery contracts. No automatic cross-journal recovery, migration, reset or retry is introduced. Grant/revoke cannot clear the Core execution record. The generic launcher has no grant/revoke channel; the preserved managed registry's authorization lifecycle remains covered by its existing tests rather than being claimed as an App UI feature.

The final assembly was repeated after trimming one inherited resource EOF blank line found by full staged diff checking. No logic changed; source hashes and actual candidate protocol/Host identity were reverified. Prior-generation artifacts and failure evidence remain preserved.

## Review, preservation and stop

Final Jev 1.14.0 review used completed-candidate technical facts only. Intermediate readiness: adequate probability 0.83; bounded scope/audit truthfulness: adequate 0.98. This is independent evidence, not a substitute for tests. Final review usage: 879 input / 98 output; architecture review usage: 729 input / 97 output. Exact Codex quota use is unavailable.

The original REPORT.md and its failed evidence remain unchanged. The R5/R6-A commits, original R5-B dirty candidate and main worktree are preserved. Main remains on 833a12b with its original 52 status entries; the saved 39 scoped paths remain unchanged. FIX-03 patch/source snapshot remains intact and was not imported. Full final diff and a Closure-specific before/after source-hash change list are included; candidate App is a local artifact outside the product commit.

```text
HOST_TRUSTED_CONTROL_CHANNEL=EXISTING_PRIVATE_START_PIPE_HOST_CHILD_IDENTITY_AND_DRAIN_PASS
PRODUCT_GRANT_REVOKE=PRESERVED_IN_SPECIFIC_MANAGED_FACTORY_NOT_GLOBAL_NOT_ADDED_TO_GENERAL_PATH
OPERATOR_SCOPE_LIFECYCLE=MANAGED_REGISTRY_TESTS_PASS_GENERAL_PATH_NOT_APPLICABLE
UNAUTHORIZED_CLIENT_REJECTION=BEARER_401_PASS_MANAGED_SCOPE_TESTS_RETAINED
SESSION_ISOLATION=PASS_ACTUAL_ASSEMBLED_RUNTIME
SHUTDOWN_DRAIN=PASS_NODE_AND_SWIFT_HOST_CHILD_TESTS_NO_NATIVE_INTERRUPT
PRODUCT_CORE_GUARD_COORDINATION=GENERAL_CORE_ACTIVE_MANAGED_FACTORY_SEPARATE_AND_FAIL_CLOSED
UNKNOWN_PARTIAL_PROPAGATION=ORIGINAL_CORE_REGRESSION_PASS_UNKNOWN_PERSISTS_ACROSS_ACTUAL_RESTART
JOURNAL_RECOVERY_BOUNDARY=SEPARATE_NO_AUTOMATIC_CLEAR_MIGRATION_OR_RETRY
RUNTIME_BUILD_INPUT_IDENTITY=DIRTY_SNAPSHOT_2556cce4ea4477e7ada4f919cc10cf6a969bdd1ac3221178be9b24b483f1080a
STALE_RUNTIME_PIN_REMOVED=YES_BUILDER_LAUNCHER_AND_APP_VERIFIER
AUDIT_MODULE_SOURCE=MINIMAL_REAL_IMPLEMENTATION_ORIGINAL_NOT_RECOVERED
RUNTIME_STATE_AUDIT_VALIDATION=ORIGINAL_HOST_ASSERTIONS_AND_NEW_NEGATIVES_PASS
CORE_TEST_RESULTS=402_PASS
PRODUCT_TEST_RESULTS=19_PASS
INTEGRATION_TEST_RESULTS=2_PASS_PLUS_AUDIT_1_HOST_CANDIDATE_1_AND_PROTOCOL_IDENTITY_QA
RUNTIME_HOST_TEST_RESULTS=62_PASS
DESKTOP_TEST_RESULTS=24_PASS
CANDIDATE_APP_ASSEMBLY=PASS_ISOLATED_AD_HOC_SIGNED
CANDIDATE_APP_PATH=artifacts/r6b-closure-final/DPM Desktop.app_IN_R6_B_WORKTREE
EMBEDDED_RUNTIME_HASH=57871d497742202743f7dbc618254bf2fef0b3010f14bc500775874498e77958
RUNNING_RUNTIME_IDENTITY=PASS_ACTUAL_CANDIDATE_NODE_PID_PARENT_EXECUTABLE_HOST_LIBRARY_TEST
ACTUAL_PRODUCT_HTTP_QA=PASS_PUBLISHED_GENERAL_PATH_WITH_NEW_CORE_NO_NATIVE_DISPATCH
HTTP_BODY_GUARD=PASS_ACTUAL_DECLARED_AND_STREAMED_64MiB_PLUS_ONE
HTTP_STDIO_DESCRIPTOR_PARITY=PASS_97_NAMES_AND_INPUT_SCHEMAS
PUBLIC_TOOL_COUNT=97
DESKTOP_GUI_QA=NOT_TESTED
NATIVE_ILLUSTRATOR_QA=NOT_TESTED
PERF_TEXT_FIX03_PRESERVED=YES_NOT_IMPORTED
PARALLEL_WORK_PRESERVED=YES
JEV_REVIEW_STATUS=ARCHITECTURE_AND_FINAL_COMPLETED_CANDIDATE_ADEQUATE_WITH_LIMITATIONS
CODEX_QUOTA_CONSUMPTION=UNKNOWN_NO_EXACT_COUNTER
R6_B_COMMIT=RECORDED_IN_closure-evidence/COMMIT.txt
READY_FOR_R6_C=YES_GENERAL_PATH_INTERMEDIATE_BASELINE
READY_FOR_PRODUCT_RELEASE=NO
```
