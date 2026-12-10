# R6-C Smart Text and Batch Production Integration — Partial Candidate

2026-12-10 (Asia/Shanghai). **NOT ACCEPTED. READY_FOR_R6_D=NO.** No commit, release, GUI or Illustrator execution.

## Integration and source identity

R6-B parent `663e8daf5e17ecfa6b99f796563f255f53453f6e` is preserved. The archived `release-fix03.patch` (SHA-256 `324828c96097cc2fe84169d35bb0bd60e446edbee457c7cccde9bdc4819c5e20`) applied without conflict. All six resulting source/test files are byte-identical to release runtime `d55d3ba1bf7facf904c7a6334fe86f5e64e36477`; see `source-identity.json`. Base replace-item already exists in the parent and was not changed. The six-file candidate remains uncommitted in the dedicated R6-C worktree. `integration.patch` contains tracked changes plus the new untracked test.

## Material semantic and evidence blockers

1. **Format restoration is not verified.** The actual Smart Text adapter captures character and paragraph attributes including font, size, leading, tracking, underline, strikeThrough, other Boolean properties, colors, and paragraph properties. `restoreText` catches individual assignment failures; `verify_restore` compares only contents and height. Thus `rolledBack=true` can be reported even when a captured formatting attribute failed to restore. The known Illustrator 31 underline/strike limitation makes this consequential. Existing in-memory tests use empty or simplified formatting state and do not establish native restoration. No formatter success or silent failure count can be asserted for real Illustrator. The final Typography helper verification does not cover this independent restore path.
2. **FIX-03's 145-target handler fixture is incompatible with R5 native transport.** It mocks the old direct result-file protocol and expects a direct JSON response. R5 now requires the atomic final execution envelope and controls pending UNKNOWN/PARTIAL state. The old process fake does not construct the required envelope and the first simulated batch leaves an UNKNOWN record in the isolated state root. Subsequent subtests are refused with `DPM_WRITES_BLOCKED`. This demonstrates conservative protection but does not measure 145 successful writes. The retained log is evidence, not evidence of an Illustrator stall. Correcting the fixture requires modeling the actual transport and coordinator and proving dispatch/partial behavior without weakening the existing assertions.
3. **Cross-stage semantics need verification before acceptance.** `modify_object`, `modify_objects` and `set_typography` explicitly reject layout-affecting Smart Text when `document_target` is supplied. Thus bound automatic layout is unsupported, not silently bound. Legacy unbound multi-stage layout still follows active-document semantics; no new claim of identity continuity or object provenance is made. R5 prevents later native dispatch once UNKNOWN/PARTIAL has latched. FIX-03 transaction requests rollback after failures; a real production-path test must establish when that rollback can execute and how completed writes, restore failure, PARTIAL and UNKNOWN reach the client. Do not restore into a different document or retry uncertain writes.

Jev 1.14.0 reviewed these sanitized facts once. It classified acceptance risk `material_gap` probability 0.99, and preserving the partial candidate while resolving the semantic conflict `adequate` probability 0.93. `jev-review.json` holds the raw response. This is not a final passing review.

## Tests and scope

- Runtime build passed in a fresh isolated copy using existing dependencies.
- Smart Text targeted: 57 passed, 6 failed (five failed subtests plus parent), no skips. The adapter/discovery fixture tests exercised horizontal/vertical/point paths, owner and collision handling and simulated restoration; the production-handler fixture failure above limits the conclusion.
- Complete isolated Node suite: 452 total, 446 passed, 6 failed, no skips. Existing document-binding, wrong-document, provenance and partial/UNKNOWN tests reported passing; suite as a whole failed. The test count is not a claim of all 423 parent tests separately passing: inspect `regression.log`.
- `BATCH_145_TARGET_RESULT=NOT_VERIFIED`. No successful current-candidate 145 production-handler measurement, native dispatch count, non-target mutation count or final independent readback can be asserted.
- No live Illustrator, GUI, stdio/HTTP production smoke or App rebuild was performed in this partial state. No design document or installed App was touched.
- No baseline test was removed or skipped; the release test is present intact. No permission UI, versions or unrelated architecture were changed.

## Minimum next work

Make restore verification compare every captured, representable character and paragraph field including font, colors, underline/strike, and preserve unreadable/unsupported fields as inability to prove restoration; never label a format mismatch as restored. Test real adapter execution with nontrivial formatting and forced setter failures. Then adapt the 145 fixture to the actual R5 transport/envelope and isolate request state, retaining its original assertions; cover changed document/UNKNOWN/PARTIAL and rollback stop semantics through production MCP handlers. If the native DOM cannot reliably restore a field, retain UNKNOWN/failure and report the limitation. Perform the user's requested full regression, protocol checks and final Jev review only after these blockers are resolved.

```text
R6_B_BASELINE_PRESERVED=YES
FIX03_SOURCE_VERIFIED=YES_6_OF_6_BYTE_IDENTICAL
FIX03_INTEGRATED=PARTIAL_UNACCEPTED_EXACT_PATCH
SMART_TEXT_INTEGRATION=BLOCKED_FORMAT_RESTORE_AND_R5_TRANSPORT_FIXTURE
BASE_REPLACE_ITEM_PRESERVED=YES
DEGENERATE_GEOMETRY_HANDLING=FIXTURE_PASS
PROTECTED_PATHS=FIXTURE_PASS_PRODUCTION_HANDLER_NOT_VERIFIED
GROUP_OWNER_VALIDATION=FIXTURE_PASS
COLLISION_PROTECTION=FIXTURE_PASS
NON_TARGET_OBJECT_PROTECTION=FIXTURE_PASS_145_HANDLER_NOT_VERIFIED
TRANSACTION_RESTORE=FORMAT_VERIFICATION_INCOMPLETE
DOCUMENT_BINDING_PRESERVED=EXISTING_BINDING_REGRESSIONS_PASS
OBJECT_PROVENANCE_PRESERVED=EXISTING_REGRESSIONS_PASS
SMART_TEXT_BINDING_COVERAGE=LAYOUT_AFFECTING_BOUND_REQUESTS_REJECTED_LEGACY_UNBOUND_ONLY
MASTER_PROTECTION_PRESERVED=EXISTING_REGRESSIONS_PASS
UNKNOWN_PARTIAL_PRESERVED=EXISTING_REGRESSIONS_PASS_SMART_TEXT_INTEGRATION_NOT_PROVEN
TYPOGRAPHY_FIX_PRESERVED=YES_UNCHANGED
FORMAT_RESTORE_VALIDATION=FAIL_EVIDENCE_GAP_CHARACTER_AND_PARAGRAPH_NOT_CHECKED
BATCH_145_TARGET_RESULT=NOT_VERIFIED
MCP_REQUEST_COUNT=NOT_VERIFIED
NATIVE_DISPATCH_COUNT=NOT_VERIFIED
NON_TARGET_MUTATION_COUNT=NOT_VERIFIED
BATCH_PERFORMANCE_EVIDENCE_LEVEL=OFFLINE_FIXTURE_ONLY_HANDLER_FAILED
REAL_ILLUSTRATOR_QA=NOT_TESTED
PUBLIC_TOOL_COUNT=97_BASELINE_NO_REGISTRATION_CHANGE
SCHEMA_DIFF=NONE
AUTOMATED_TEST_RESULTS=446_PASS_6_FAIL_0_SKIP
ORIGINAL_423_REGRESSION_RESULTS=NOT_SEPARATELY_ATTRIBUTED_SEE_LOG
FIX03_REGRESSION_RESULTS=57_PASS_6_FAIL_TARGETED
RUNTIME_BUILD=PASS
STDIO_PROTOCOL_QA=NOT_TESTED
PRODUCT_HTTP_QA=NOT_TESTED
PARALLEL_WORK_PRESERVED=YES
JEV_REVIEW_STATUS=COMPLETED_MATERIAL_GAP_FINAL_ACCEPTANCE_NOT_REVIEWED
REMAINING_PRODUCT_LIMITATIONS=FORMAT_RESTORE_TRUTH_R5_NATIVE_FIXTURE_MULTISTAGE_BINDING_NATIVE_QA
CODEX_QUOTA_CONSUMPTION=UNKNOWN
R6_C_BRANCH=codex/r6-c-smart-text
R6_C_COMMIT=NONE
READY_FOR_R6_D=NO
READY_FOR_PRODUCT_RELEASE=NO
```
