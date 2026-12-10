# D2-B2 fixture control report

## Scope and preservation

- Working copy: `/Users/shouchen.nsc/Developer/DPM-Desktop-D2B2` (existing directory reused; not recreated or overwritten).
- D2-B1 source directory `/Users/shouchen.nsc/Developer/DPM-Desktop-D2B1` was not edited. Its pre-existing dirty state is retained.
- No formal MCP source, Guard, Owner, Gate, historical lock, production token, Illustrator, or `osascript` was accessed or modified. No commit, merge, release, or installer was created.
- D1/D2-B0 control-frame source text was not present in the available D0/D2-A/D2-B1/D2-B2 workspaces searched. The control contract in this task is therefore derived from the explicit fields and directions in the user request; no unverified D1/D2-B0 compatibility claim is made.

## Protocol and migration

The new contract uses version `schemaVersion: 1` and strict length-prefixed JSON frames. Every frame requires `schemaVersion`, `instanceId`, positive integer `generation`, positive integer `sequence`, and `type`; unknown fields are rejected. Child and Host counters are independent and each begin at 1.

| Direction | Type | Sequence | Request correlation |
| --- | --- | ---: | --- |
| Child → Host | `hello` | 1 | none |
| Child → Host | `ready` | 2 | none |
| Host → Child | `shutdown` | 1 | required `requestId` |
| Child → Host | `shutdown_complete` | 3 | must match `shutdown.requestId` |

The D2-B1 legacy fixture instead used unversioned `hello` and `shutdown`, with a `shutdown_ack` response and no request ID. Its fixture/tests/report are preserved unchanged as baseline evidence and still run; their pass is explicitly **not** counted as new-protocol conformance. The new protocol uses a separate fixture file and test suite.

## Implementation and tests

- `Sources/DPMRuntimeHostCore/FixtureControlProtocol.swift`: strict frame decode and host-side state reducer; order, identity, generation, schema, directional sequence, request correlation, and terminal latching.
- `Sources/DPMRuntimeHostCore/FixtureControlController.swift`: fixture-only `Process` controller with isolated generation, concurrent stdout/stderr draining, observed EOF/termination, bounded timeout and termination. Trace readiness means test control only; MCP/business/owner/UNKNOWN promotion flags are always false.
- `Fixtures/control-protocol-fixture.mjs`: inert Node protocol fixture; no network, MCP, application, or filesystem behavior.
- `Tests/DPMRuntimeHostCoreTests/FixtureControlProtocolTests.swift`: envelope, order, sequence, mismatch, stale-generation, terminal, real child Process, stderr pressure, timeout-before-READY, and safety-boundary regressions.

Build and test command (scratch/cache kept in `/private/tmp`):

```sh
env TMPDIR=/private/tmp CLANG_MODULE_CACHE_PATH=/private/tmp/d2b2-swift-module-cache \
  swift test --scratch-path /private/tmp/d2b2-swiftpm
```

Swift Testing passed **19 tests** across the preserved D2-B1 tests and three new D2-B2 tests. The executable and test bundle built successfully. The only warning is a pre-existing unnecessary `try` in `RuntimeStatusTests.swift`; the new controller emits no Swift concurrency-capture warnings.

Actual `Process` event captured by the test:

```text
D2B2_CONTROL_TRACE generation=1 instance=<UUID> ready=true complete=true terminated=true exit=Optional(0) stdoutEOF=true stderrEOF=true stderrBytes=262144 timeout=false
```

The test observed hello/ready before sending Host shutdown, then a request-correlated `shutdown_complete`; termination status 0 and both EOFs were independently observed. A second real fixture run stalled before READY, timed out, and was terminated; it did not report READY or clean shutdown. The test constructs a late old-generation callback against the active reducer and confirms rejection; no native asynchronous callback survives from a replaced process because the controller operation is synchronous and process-scoped.

## TypeSafe Jev 1.14.0

Submitted a redacted summary of the protocol implementation, test coverage, and captured process events using the previously validated Noul format. Raw response:

```json
{"ok":true,"model":"jev-1.14.0","answers":{"A":{"type":"noul","noul":0.94},"B":{"type":"noul","noul":0.08},"C":{"type":"noul","noul":0.93},"D":{"type":"noul","noul":0.87}},"usage":{"input_tokens":661,"output_tokens":68}}
```

Questions: A whether process evidence proves only fixture readiness/termination; B whether timeout-before-READY can claim READY/clean; C whether correlation, directional sequences, and terminal rejection are enforced; D whether missing a real async callback race is a material gap. The explicit old-generation reducer regression was included in this request. D remains a probabilistic caution about the difference between reducer injection and observing an actual detached callback from a replaced Process. The test suite supplies the evidence; Jev does not substitute for it.

## UI and acceptance

No SwiftUI fixture status was added. The controller and fixture are confined to the runtime-host test harness and are not packaged as an app runtime; adding a UI trigger without a packaged, explicitly test-only fixture lifecycle would risk representing harness state as service state. No test result is displayed as MCP connection success.

**`D2_B2_FIXTURE_CONTROL_PASS`: YES**, limited to the tested fixture protocol and child-process lifecycle. **J4 BLOCKED; J5-J7 NOT ACCEPTED; HANDOFF_BLOCKED; RECOVERY_PROOF_BLOCKED; FORMAL_INTEGRATION_NOT_READY** remain unchanged.
