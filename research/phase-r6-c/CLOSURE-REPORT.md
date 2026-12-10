# R6-C Final Closure — Smart Text Integration Reliability

2026-12-10 (Asia/Shanghai). **READY_FOR_R6_D=YES. READY_FOR_PRODUCT_RELEASE=NO.** This supersedes the earlier partial Closure report, which is preserved along with all failed logs. No Desktop/Host source or formal version was changed; no App was assembled, installed or published in this phase.

## Completed integration

Parent is R6-B `663e8daf5e17ecfa6b99f796563f255f53453f6e`; branch is `codex/r6-c-smart-text`. FIX-03 was not reimported. The original six-file patch, source comparison and failed reports remain unchanged. Discovery, finite/non-negative geometry checks, layout eligibility separation, protected horizontal/vertical/single-point paths, Group owner/hierarchy, collision checks, non-target validation and restoration logic are retained. Basic replace-item is unchanged.

The additional production changes are limited to format evidence and an internal document scope: explicit snapshot field statuses/final comparison in the Smart Text adapter; optional adapter transaction scope; reuse of R5 binding/Document slots at the shared JSX execution boundary. No public tool, schema, permission UI or new identity database was added.

## Production transport fixture and 145 targets

The old OS-boundary fake was adapted to execute the **complete generated production JSX**, including helpers, result capture and `__dpmPublish`. Its File implementation writes/renames the real atomic transport files; the coordinator parses the actual final envelope. The simulated process callback is successful only after the VM has completed the JSX. A persistent VM retains native reference identity across stages. Each independent lifecycle has a private state root; UNKNOWN/PARTIAL state is retained within that lifecycle. No production protocol was changed and no tool success payload was injected.

The real SDK MCP handler and execution coordinator now successfully process 1, 10, 50 and 145 targets. The 145 case records:

| Measurement | Result |
|---|---|
| MCP request count | 1 |
| Native dispatch boundary count | 3, simulated transport |
| Phases | snapshot, mutation, independent protected-item read |
| Target count / final content success | 145 / 145 |
| Non-target mutation count | 0: horizontal, vertical, single-point paths and unrelated text |
| Document traversal / snapshot / mutation callback | 1 / 1 / 1 |
| Final readback | All target contents independently read from fixture DOM after handler completion; path geometry and non-target text compared to original snapshots |

This is **OFFLINE_SIMULATED_PRODUCTION_HANDLER_AND_JSX** evidence. There were zero actual AppleEvents/Illustrator dispatches. Three simulated native stages do not mean one native dispatch, and this is not real Illustrator timing. Native batch performance remains for R7.

All original FIX-03 assertions are preserved. The historical deterministic rollback assertions execute against the direct handler/real adapter separately from the production MCP PARTIAL lifecycle. This distinction is necessary: a production PARTIAL latch must prohibit restore dispatch. The actual MCP test proves PARTIAL with completed changes, `ROLLBACK_FAILED`, only two dispatches (snapshot + mutation), and no additional dispatch for a subsequent write. It does not claim that production PARTIAL recovered successfully. The direct deterministic test separately verifies five phases and restored content/geometry. Neither result substitutes for the other.

## Format snapshot and restoration truth

Snapshot records successful scalar/normalized enum values, undefined optional properties as `_notApplicable` (missing required size/leading/tracking/flags/font are `_unreadable`), and getter/type errors as `_unreadable`. Font name, colors, per-character kerning and paragraph fields are included. Kerning undefined is explicitly classified rather than serialized to an ambiguous null. Getter errors for fields outside the scalar reader cause snapshot failure rather than allowing an unproven write. Native DOM objects are never recursively serialized: colors use the existing normalized color representation and enums require a finite primitive value.

Restore continues to use the existing setters; no extra setter attempts or retries were added. Final verification compares content/height and every expected formatting field/status. Strings and Booleans retain type/value, numbers use tolerance 0.0001, arrays require equal length, fonts compare by name and colors by normalized fields. Null/undefined/unreadable evidence cannot establish complete restoration. Inapplicable fields have explicit status rather than being mistaken for read failures. Final state can verify despite a setter exception if the final values match; an actual mismatch cannot return verified restoration.

Actual production adapter JSX VM tests cover mixed per-character fonts/size, leading/tracking, colors, Boolean flags, paragraph properties, unreadable getter, final drift in underline/strike/font/size/color/paragraphs, and setter error with the correct final state. Unrecognized colors are also unprovable rather than treated as a known color. No normal successful mutation adds a restore verification request; the 145 case still uses three stages. These VM tests do not prove Adobe DOM behavior. Known native underline/strike limitations remain; a failed or unreadable restore is reported as unproven/failed rather than forced success.

## Same native Document across transaction phases

`withSmartTextDocument` creates a private R5 AsyncLocalStorage scope only for production adapter layout transactions. The first snapshot retains the actual active native Document using `dpmRememberOpenDocument`, in the same JSX execution that reads it. The returned existing stage token is retained in that scope. Subsequent JSX stages use `dpmActiveDocumentCheck` and the existing open-document slot/native reference before executing the handler body. This covers mutation, protection reads, height setters, owner movement and restore via the same runner. It checks opening/reference identity and backing-generation constraints, not just filename, path or object UUID; it does not activate a document.

Tests through production MCP and the real runner verify snapshot-time switch, apply-time switch, source closing/invalidity, and UNKNOWN result loss. The alternate document exposes the same UUID lookup entry point, but that lookup is never reached. A deterministic direct-handler test switches immediately before restore and verifies no restore write. On production PARTIAL/UNKNOWN, the coordinator refuses before another native spawn. Completed target changes remain visible and the client receives truthful PARTIAL/UNKNOWN evidence. No automatic retry or rollback into another active document occurs.

Explicit `document_target`/object-reference requests invoking automatic layout retain the existing rejection boundary. This internal document scope is not a claim of a new public bound-layout API or full automatic-layout object-reference support. Existing bound non-layout writes, object provenance, UUID reads, MASTER and Typography final verification remain covered by unchanged regressions.

## Final validation

- Runtime build: PASS.
- Smart Text/FIX-03 new test file: **44/44**, no skips.
- Full Node suite: **467/467**, no skips. All 48 baseline test files are present. The only existing test-file delta is the three-line FIX-03 protection-read helper; no old assertion is removed. With 44 passing new-file tests, all original 423 are included and passing. See `original-423-proof.json` and complete log.
- An initial full run had one unrelated HTTP status assertion contaminated by historical default-root UNKNOWN from the old failed fixture. That state was not removed. The final run uses a preload giving each Node test worker a private execution root; production coordination and lifecycle locks remain enabled. Both failed and final logs are preserved.
- The actual unchanged generic product HTTP launcher was run with freshly compiled R6-C Runtime in a temporary Runtime-only resource layout. HTTP/stdio initialize/tools/list, 97 names/input schemas, Bearer rejection, body limits, session separation, raw safety-parameter rejection and seeded UNKNOWN persistence pass. This is Runtime staging protocol QA, **not App assembly or GUI QA**. Generic use remains unchanged; the separate managed factory is not globally enabled.
- Desktop/Host tests were not repeated because their source is unchanged. Real Illustrator QA is NOT_TESTED; no design files or official MCP were used.

Jev 1.14.0 final review used sanitized completed-candidate facts. Safety adequate probability 0.93; minimality adequate 0.99 (930 input / 99 output tokens). It explicitly reviewed the native-evidence limits and the deterministic-versus-PARTIAL test distinction. It is supporting review, not a replacement for tests.

## Evidence and stop

Final evidence contains source hashes, full incremental patch, worker-isolation bootstrap, production protocol harness/result, complete regression/build/targeted logs and raw Jev response. Original reports/patches and failed logs are preserved. Main worktree remains at its original 52 dirty entries; R5-B and R6-B baselines are unchanged. Source integration is ready for R6-D assembly and cross-module validation, not publication.

```text
FORMAT_SNAPSHOT_COMPLETENESS=EXPLICIT_READABLE_NOT_APPLICABLE_UNREADABLE
FORMAT_RESTORE_VERIFICATION=PASS_ACTUAL_ADAPTER_JSX_VM_NATIVE_LIMITS_RETAINED
FALSE_ROLLBACK_SUCCESS_PREVENTED=UNREADABLE_OR_MISMATCH_CANNOT_VERIFY
NORMAL_SUCCESS_PATH_OVERHEAD=NO_ADDITIONAL_NATIVE_DISPATCH_145_STILL_3
R5_TRANSPORT_FIXTURE_COMPATIBILITY=PASS_REAL_HANDLER_COORDINATOR_ATOMIC_ENVELOPE
BATCH_145_TARGET_RESULT=145_OF_145_OFFLINE_SIMULATED
MCP_REQUEST_COUNT=1
NATIVE_DISPATCH_COUNT=3_SIMULATED_0_REAL_ILLUSTRATOR
TARGET_SUCCESS_COUNT=145
NON_TARGET_MUTATION_COUNT=0
FINAL_READBACK_RESULT=145_CONTENTS_AND_NON_TARGET_GEOMETRY_UNCHANGED_FIXTURE
CROSS_DOCUMENT_WRITE_PROTECTION=PASS_SNAPSHOT_APPLY_SWITCH_CLOSED_ORIGIN_SAME_UUID_LOOKUP_NOT_REACHED
CROSS_DOCUMENT_RESTORE_PROTECTION=PASS_SAME_NATIVE_DOCUMENT_CHECK_AND_PRESPAWN_LATCH
UNKNOWN_PARTIAL_BEHAVIOR=TRUTHFUL_COMPLETED_CHANGES_RETAINED_NO_EXTRA_DISPATCH_NO_RETRY
SMART_TEXT_BINDING_COVERAGE=INTERNAL_OPEN_INSTANCE_PIN_PUBLIC_BOUND_LAYOUT_STILL_REJECTED
R5_SAFETY_CONTRACTS_PRESERVED=ORIGINAL_REGRESSIONS_PASS
ORIGINAL_423_REGRESSION_RESULTS=ALL_423_PRESERVED_AND_PASS_IN_FINAL_FULL_RUN
FIX03_REGRESSION_RESULTS=ALL_PRESERVED_NEW_FILE_44_PASS
AUTOMATED_TEST_RESULTS=467_PASS_0_FAIL_0_SKIP
RUNTIME_BUILD=PASS
STDIO_PROTOCOL_QA=PASS
PRODUCT_HTTP_QA=PASS_ACTUAL_GENERIC_LAUNCHER_RUNTIME_STAGING
PUBLIC_TOOL_COUNT=97
SCHEMA_DIFF=NONE
REAL_ILLUSTRATOR_QA=NOT_TESTED_R7
BATCH_PERFORMANCE_EVIDENCE_LEVEL=OFFLINE_SIMULATED_PRODUCTION_HANDLER_AND_JSX_NOT_NATIVE_TIMING
PARALLEL_WORK_PRESERVED=YES
JEV_REVIEW_STATUS=FINAL_ADEQUATE_WITH_NATIVE_QA_LIMITATIONS
REMAINING_PRODUCT_LIMITATIONS=REAL_ILLUSTRATOR_FORMAT_AND_BATCH_PERFORMANCE_R7_PUBLIC_BOUND_LAYOUT_UNSUPPORTED
CODEX_QUOTA_CONSUMPTION=UNKNOWN_NO_EXACT_COUNTER
R6_C_COMMIT=SEE_FINAL-COMMIT.txt
READY_FOR_R6_D=YES
READY_FOR_PRODUCT_RELEASE=NO
```
