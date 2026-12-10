# R6-B — Desktop & Runtime Host Product Integration

2026-12-09 (Asia/Shanghai). **NOT ACCEPTED; READY_FOR_R6_C=NO.** An isolated intermediate candidate is preserved, with no integration commit or App assembly. R6-A and all original worktrees remain intact.

## Result and remaining architectural boundary

The candidate builds the R6-A core with recovered product modules and a published Desktop/Host source tree. Core + product regression is 423/423, including the original 402 unchanged tests. Desktop's existing 24 fixture tests and its `DPM_PRODUCT_BUILD` compile pass. Host compiles; 61/62 tests pass, with one missing-audit-module test failure retained. These results do not establish an assembled, authorized Desktop product.

The remaining product control boundary is concrete:

1. The Build 8 `ProductAdapter/product-http-launcher.mjs` actually starts `createDesignProductionMcpServer`, not `productSessionFactory` / `startProductHttpMcpServer`. Bearer authentication and the 64 MiB limit are active there, but source presence of product authorization/history does not prove that the shipped launcher invoked them. The separate recovered `runtime/src/mcp/http.ts` provides the authorized product factory and control API.
2. The released Swift Host/App source has no grant/revoke/session-to-operator-scope control implementation. The original launcher pipe accepts a `start` command only; the other formal HTTP control resource accepts `shutdown`. The product authorization registry explicitly requires grants from a trusted inherited Desktop pipe. Simply changing the server factory would deny all product operations, and bypassing grants would weaken authorization. Connecting these controls requires a bounded Host/App authorization flow and lifecycle design, beyond a mechanical source import. No authorization UI or implicit grants were invented.
3. `desktop/scripts/build-product-app.sh` and the released launcher still pin historical Runtime `d55d3ba`. That script must not assemble this candidate: it would re-embed the old core and FIX-03. A new reviewed build input/identity contract is required together with the product control wiring. Candidate App assembly was intentionally not attempted with the stale script.
4. One recovered Host test requires `DPM_TEST_RUNTIME_STATE_AUDIT_MODULE`. No implementation of `RuntimeStateAccessAudit` was present in the recovered source bundle or the scoped source snapshot. The test remains present and fails; no replacement mock or skip was added.

This is a preserved partial candidate, not a completed R6-B product. No new accepted commit is created. The next bounded engineering work is to design the Host's trusted control channel using the existing product registry API, then bind the builder to the integrated source tree and verify actual assembled-process identity. That work must preserve scope revocation, shutdown drain, Core UNKNOWN and both journal responsibilities.

## Integration performed

Base: `8aa446811ee2257d4efad8502e89049680d84b65`, branch `codex/r6-b-product-integration`.

Recovered product modules are added without replacing existing R5 security files. Five existing core files have limited adaptations: server registration, managed-session guard injection, native-execution receipt reporting, same-stage JSX product assertion and local-transport product assertion. The recovered Desktop tree is placed at `desktop/` with source/resources/tests/build scripts kept in their original categories. UI prototypes, research archives, original state stores and unrelated dirty files are not imported as product code.

Product server composition preserves the R5 raw-argument WeakMap and request signal wrapper, document binding, object-reference enforcement, execution coordinator and tool registrations. The product guard manifest explicitly classifies the three audited new registrations: `list_documents`, `capture_preview` (read) and `switch_document` (identity). Existing product tests' historical tool count is updated from 94 to 97; the descriptor equality assertion remains in place. One test helper path is adjusted for the repository layout. No original R6-A test file is changed or removed. FIX-03's deferred test was not imported into the final candidate.

Diagnostics must wrap outside the R5 coordinator. An initial inside placement converted proven rejection evidence to a generic diagnostic; that placement was corrected. Diagnostics are installed only for configured product options, preserving ordinary Core error contracts. The normal server does not inject an undefined guard into legacy structural registry implementations.

## Native evidence and UNKNOWN/PARTIAL

The old product admission expects `NativeReceipt` evidence, whereas R5 uses atomic native result envelopes and can observe a final envelope before the transport process exits. A valid envelope alone is not treated as synchronous transport return.

The adapter creates a product ticket at the actual shared native execution boundary. It records native return only from the successful process callback. If a product-tracked request receives a final envelope before exit, it waits at most the existing grace/deadline budget for transport exit; no timeout is raised and no native dispatch is retried. A nonzero exit or unconfirmed exit does not acquire synchronous-return proof. Default untracked core behavior remains unchanged. The regression invokes a controlled Node transport with identical returned envelopes and independently varies process exit status: exit 0 proves return, exit 1 does not. This is OFFLINE_FIXTURE, not Illustrator QA.

The existing product Document assertion is attached to the actual JSX operation, after R5 target verification when a target is bound. The local bridge also runs its product assertion before its operation body. This reuses the recovered product's managed binding rather than creating another document token mechanism.

If tracked admission cannot confirm a result, it now preserves the original Core response and its execution metadata, sets `isError`, and adds `dpm.productAdmission`. It does not replace PARTIAL/UNKNOWN evidence with an unrelated success or zero-mutation claim. Journals retain separate responsibilities: Core records actual native uncertainty; product admission records scope/history/receipt proof. Recovery across both is not declared accepted because the complete Host product flow has not run.

## Validation by category

| Category | Evidence | Outcome / limit |
|---|---|---|
| Core regression | `r6b-tests-bridge-final.log` | Original 402 tests retained and passing. |
| Product regression | same log, product authorization/history/HTTP/staging tests | 19 additional existing product tests passing. |
| New integration regression | `tests/product-native-envelope-integration.test.ts` | 2 tests passing: independent native exit evidence and same-stage local assertion. Total Node suite: 423 passed, no skips. |
| PRODUCTION_HANDLER_PROTOCOL_QA | HTTP tests + `http-safety-probe.json` | initialize, list, auth rejection, descriptor equality, raw unsupported document_target/object_references refusal and unauthorized modify refusal. No native write. |
| Core stdio | `r6b-stdio.json` | Real CLI initialize/tools/list: 97 descriptors. Core binding/provenance/UNKNOWN covered by unchanged existing regression; no new native QA claim. |
| OFFLINE_FIXTURE body guard | `r6b-body.log` | Published launcher resource passes auth/Host/Origin checks, declared production limit+1, scaled streaming boundary, and 145-operation SDK payload fixture. This is not the authorized product HTTP factory or a real Illustrator batch. |
| Runtime Host | `r6b-host-final.log` | Build succeeds; 62 tests run, 1 failure (missing audit module), 61 passing. Includes real Node fixture lifecycle, abnormal exit, timeout and fixed QA port conflict. |
| Desktop | `r6b-app-configured.log`, `r6b-product-build.log` | 24 fixture tests pass; product compilation flag build passes. No GUI launch. |
| Candidate assembly / running embedded identity | No assembled artifact | NOT_TESTED: old builder pins wrong Runtime. |
| NATIVE_ILLUSTRATOR_QA / DESKTOP_GUI_QA | Not run | No test authorization requested because no native or GUI operation was needed for the performed checks. |

Initial sandbox-only HTTP tests hit listen EPERM and Swift initially lacked configured Node identity/cache paths. Those environment prerequisites were supplied through normal approved execution and isolated caches; final logs above are authoritative. No system permissions or installation were changed.

## Source preservation

The five R6-A archive/patch hashes were verified against SHA256SUMS.json: parallel snapshot, manifest, tracked dirty patch, accepted R5 evidence archive and FIX-03 patch all match. All 39 scoped original main-worktree source/resource paths still match their saved hashes. The original 52 top-level dirty entries remain.

Only 5 of the 39 parallel snapshot files exactly match the staged released product tree. The exact per-file comparison is `parallel-source-comparison.json`. This is not a claim that the other 34 should be overwritten: Smart Text/FIX-03 and QA/prototype/earlier shell variants remain recoverable in the original snapshot and source archive, excluded from this incomplete product candidate. Build 8 is the production source reference; later-looking fixture/UI bytes are not promoted by date. The main checkout and R5-B dirty candidate were not edited.

`candidate-source-manifest.json` identifies the source bytes actually tested, with SHA-256 values; `core-delta-paths.json` names the five modified existing core files. `incremental.patch` contains the complete tracked plus new-file candidate diff. The source is preserved uncommitted in the dedicated worktree. Actual built Node/Swift paths were temporary QA paths, not the installed App or formal Runtime.

## Jev review boundary

One sanitized Jev 1.14.0 request assessed the then-unbridged evidence/control gaps. It returned material_gap probability 1.0 for complete acceptance, and adequate probability 0.68 for the bounded next-repair direction (744 input / 98 output tokens). Native receipt/assertion adaptations and regression subsequently passed, but Host authorization wiring and stale build inputs remain unresolved. The earlier response is not presented as post-change approval. No repeated request was made to obtain an acceptance classification. Raw response: `jev-review.json`.

```text
R6_A_BASELINE_PRESERVED=YES_ORIGINAL_COMMIT_INTACT
BUILD8_PRODUCT_SOURCE_VERIFIED=YES_LOCAL_GIT_OBJECT_f66e5b5
PRODUCT_AUTHORIZATION_PRESERVED=MODULES_AND_TESTS_YES_HOST_WIRING_INCOMPLETE
OPERATOR_SCOPE_PRESERVED=MODULES_YES_END_TO_END_NOT_ACCEPTED
PRODUCT_HISTORY_PRESERVED=MODULES_AND_TESTS_YES
STRUCTURED_DIAGNOSTICS_PRESERVED=PRODUCT_OPTIONS_ONLY_CORE_ERROR_COMPATIBILITY_RETAINED
HTTP_AUTHENTICATION_PRESERVED=PASS_PRODUCT_HANDLER_PROTOCOL
HTTP_BODY_GUARD_PRESERVED=PASS_RELEASED_LAUNCHER_FIXTURE_NOT_UNIFIED_HTTP_FACTORY
TRACKED_ADMISSION_PRESERVED=YES_WITH_ORIGINAL_CORE_RESULT_EVIDENCE
PRODUCT_CORE_GUARD_COORDINATION=PARTIAL_NATIVE_BRIDGE_TESTED_HOST_FLOW_UNVERIFIED
UNKNOWN_PROPAGATION=CORE_TESTS_PASS_PRODUCT_FULL_FLOW_NOT_TESTED
PARTIAL_RESULT_PROPAGATION=ORIGINAL_RESPONSE_RETAINED_COMPLETE_FLOW_NOT_TESTED
DOCUMENT_TARGET_PRESERVED=CORE_REGRESSION_AND_HTTP_RAW_REJECTION_PASS
OBJECT_REFERENCES_PRESERVED=CORE_REGRESSION_AND_HTTP_RAW_REJECTION_PASS
MASTER_PROTECTION_PRESERVED=ORIGINAL_TESTS_PASS_PRODUCT_NATIVE_FLOW_NOT_TESTED
DESKTOP_APP_SHELL_INTEGRATION=RECOVERED_SOURCE_STAGED_PRODUCT_CONTROL_INCOMPLETE
RUNTIME_HOST_INTEGRATION=SOURCE_STAGED_BUILD_PASS_ONE_EXISTING_AUDIT_TEST_BLOCKED
EMBEDDED_RUNTIME_IDENTITY=NOT_TESTED_NO_APP_ASSEMBLED
PRODUCT_RELEASE_FEATURE_PARITY=INCOMPLETE
HTTP_STDIO_DESCRIPTOR_PARITY=PASS_97_INPUT_SCHEMAS_EQUAL_VIA_SHARED_FACTORY
PUBLIC_TOOL_COUNT=97
SCHEMA_DIFF=NONE
CORE_TEST_RESULTS=402_PASS
ORIGINAL_402_REGRESSION_RESULTS=ALL_PRESERVED_AND_PASS
PRODUCT_TEST_RESULTS=19_PASS
RUNTIME_HOST_TEST_RESULTS=61_PASS_1_FAIL_MISSING_AUDIT_MODULE
DESKTOP_TEST_RESULTS=24_PASS
INTEGRATION_TEST_RESULTS=2_PASS_PLUS_HTTP_PREFLIGHT_PROBE
STDIO_PROTOCOL_QA=INITIALIZE_AND_LIST_PASS
HTTP_PROTOCOL_QA=PARTIAL_PRODUCT_HANDLER_PASS_ASSEMBLED_HOST_FLOW_NOT_TESTED
RUNTIME_HOST_BUILD=PASS
DESKTOP_BUILD=PASS_INCLUDING_DPM_PRODUCT_BUILD
CANDIDATE_APP_ASSEMBLY=NOT_TESTED_STALE_RUNTIME_PIN
DESKTOP_GUI_QA=NOT_TESTED
NATIVE_ILLUSTRATOR_QA=NOT_TESTED
PERF_TEXT_FIX03_PRESERVED_FOR_R6_C=YES_ARCHIVE_UNCHANGED_NOT_IMPORTED
PARALLEL_WORK_PRESERVED=YES_39_SNAPSHOT_PATH_HASHES_UNCHANGED_52_STATUS_ENTRIES
REMAINING_PRODUCT_LIMITATIONS=HOST_GRANT_REVOKE_CONTROL_BUILD_INPUT_PIN_AUDIT_MODULE_COMPLETE_SAFETY_FLOW_QA
JEV_REVIEW_STATUS=MATERIAL_GAP_RECORDED_NOT_POST_CHANGE_APPROVAL
CODEX_QUOTA_CONSUMPTION=UNKNOWN_NO_EXACT_COUNTER
R6_B_BRANCH=codex/r6-b-product-integration
R6_B_COMMIT=NONE_UNACCEPTED_CANDIDATE_PARENT_8aa4468
READY_FOR_R6_C=NO
READY_FOR_PRODUCT_RELEASE=NO
```
