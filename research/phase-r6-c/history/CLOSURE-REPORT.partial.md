# R6-C Closure — Partial Candidate, Not Accepted

2026-12-10. R6-C remains blocked; no commit or release. Original `REPORT.md`, failed logs and FIX-03 patch remain preserved.

## Work completed

Added a conservative final-state comparison in the production Smart Text `verify_restore` JSX. Captured numeric values compare with a small tolerance, strings and Booleans compare by type/value, arrays require equal length and objects require every expected property. Missing fields, null, undefined and non-comparable values do not establish restoration. No new setter or extra normal-success dispatch was added. An actual adapter JSX VM test passes for an unchanged serialized snapshot, size mismatch, missing Boolean and unknown color. `closure-format.log` and `closure-build.log` record this limited check.

This is **not a complete fix**. The existing snapshot collector catches some read errors and omits those attributes. Comparing only captured fields cannot prove omitted formatting was restored. The new test does not establish the required underline/strike/font/paragraph/mixed-format/setter-exception matrix, or native Illustrator behavior. The candidate is not safe to describe as fully verified.

The historical 145-target test was not adapted in this partial turn. Its existing legacy result-file fake remains incompatible with the R5 execution envelope. Previous targeted and complete isolated regression evidence is preserved: 57/63 targeted and 446/452 overall passed; six failures, no skips. These counts are before the new partial comparison and must not be treated as a final passing regression. No new full regression was run after the incomplete change.

## Safety boundary

Layout-affecting requests explicitly carrying document binding remain rejected; that behavior is unchanged. Legacy unbound multistage Smart Text can observe the active document again during a restore. Snapshot/apply document switching must be guarded before a production restore can be considered safe. R5's UNKNOWN/PARTIAL latch prevents subsequent native dispatch after uncertainty, but no current production-handler test proves all deterministic failure and cross-document restore cases. Do not infer safety from successful in-memory transactions. MASTER, object provenance, and typography baseline are not intentionally altered; full post-change regressions remain outstanding.

Jev 1.14.0 reviewed the actual partial implementation once: acceptance `material_gap` probability 1.0; preserving the non-accepted candidate was `adequate` probability 0.98. Raw response: `closure-jev-review.json` (616 input / 94 output tokens).

## Remaining work

Establish a complete read/compare contract for every required captured attribute; represent unreadable/unsupported fields explicitly and fail closed, while testing final values after setter exceptions. Add the A–I actual JSX format matrix. Adapt the original 145 production-handler fixture to R5 atomic final envelopes and isolated state, keeping its assertions. Pin/validate the same native Document across unbound Smart Text phases or refuse unsafe restore before mutation of another document; retain existing bound-layout rejection. Test UNKNOWN/PARTIAL stop and actual client evidence. Then rerun the original 423, all FIX-03 tests, new tests, stdio and real HTTP handler checks and final Jev review.

```text
FIX03_BASE_PATCH_PRESERVED=YES
INTEGRATION_DELTA=PARTIAL_FORMAT_FINAL_STATE_COMPARISON_AND_ONE_VM_TEST
FORMAT_RESTORE_VERIFICATION=INCOMPLETE_SNAPSHOT_OMISSION_UNRESOLVED
FALSE_ROLLBACK_SUCCESS_PREVENTED=PARTIAL_CAPTURED_READABLE_FIELDS_ONLY
NORMAL_SUCCESS_PATH_OVERHEAD=NO_NEW_DISPATCH
R5_TRANSPORT_FIXTURE_COMPATIBILITY=NOT_FIXED
BATCH_145_TARGET_RESULT=NOT_VERIFIED
MCP_REQUEST_COUNT=NOT_VERIFIED
NATIVE_DISPATCH_COUNT=NOT_VERIFIED
TARGET_SUCCESS_COUNT=NOT_VERIFIED
NON_TARGET_MUTATION_COUNT=NOT_VERIFIED
FINAL_READBACK_RESULT=NOT_VERIFIED
CROSS_DOCUMENT_RESTORE_PROTECTION=NOT_PROVEN_LEGACY_UNBOUND_RISK
UNKNOWN_ROLLBACK_BEHAVIOR=R5_LATCH_PRESENT_FULL_HANDLER_TEST_OUTSTANDING
PARTIAL_ROLLBACK_BEHAVIOR=R5_LATCH_PRESENT_FULL_HANDLER_TEST_OUTSTANDING
SMART_TEXT_BINDING_COVERAGE=BOUND_LAYOUT_REQUEST_REJECTED
R5_SAFETY_CONTRACTS_PRESERVED=POST_CHANGE_REGRESSION_NOT_COMPLETED
ORIGINAL_423_REGRESSION_RESULTS=NOT_SEPARATELY_VERIFIED_AFTER_CHANGE
FIX03_REGRESSION_RESULTS=NOT_PASSED_OLD_TRANSPORT_FIXTURE
AUTOMATED_TEST_RESULTS=ONE_NEW_TARGETED_TEST_PASS_PREVIOUS_SUITE_446_PASS_6_FAIL
RUNTIME_BUILD=PASS
STDIO_PROTOCOL_QA=NOT_TESTED
PRODUCT_HTTP_QA=NOT_TESTED
PUBLIC_TOOL_COUNT=97_BASELINE_NO_SCHEMA_CHANGE
SCHEMA_DIFF=NONE
REAL_ILLUSTRATOR_QA=NOT_TESTED
BATCH_PERFORMANCE_EVIDENCE_LEVEL=NOT_VERIFIED
PARALLEL_WORK_PRESERVED=YES
JEV_REVIEW_STATUS=PARTIAL_CANDIDATE_MATERIAL_GAP
REMAINING_PRODUCT_LIMITATIONS=SNAPSHOT_COMPLETENESS_CROSS_DOCUMENT_RESTORE_R5_FIXTURE_AND_FULL_REGRESSION
CODEX_QUOTA_CONSUMPTION=UNKNOWN
R6_C_COMMIT=NONE
READY_FOR_R6_D=NO
READY_FOR_PRODUCT_RELEASE=NO
```
