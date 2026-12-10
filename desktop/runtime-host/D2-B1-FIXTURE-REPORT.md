# D2-B1 fixture lifecycle report

## Scope and environment

- Workspace: `/Users/shouchen.nsc/Developer/DPM-Desktop-D2B1`
- HEAD at start: `937e0d16046209ffeceeeed089f991e39fe0db41`
- Starting working tree already contained D2-A desktop changes; those changes were retained. Write probe created and removed `.codex-d2b1-write-probe.tmp` successfully.
- No D2-A, formal MCP, business source, Guard, Owner, Gate, or frozen QA file was edited by this work.
- Node fixture is `Fixtures/lifecycle-fixture.mjs`; it has no network, filesystem, or application behavior.

## Changed files

- `Sources/DPMRuntimeHostCore/FixtureLifecycle.swift`: bounded 4-byte big-endian length-prefixed JSON codec and fail-closed shutdown evidence assessment.
- `Fixtures/lifecycle-fixture.mjs`: one inert process fixture with exact hello/shutdown schemas, generation and instance binding, increasing request sequence, ACK, stdout close, and exit. Optional bounded stderr output exists only to exercise drainage.
- `Tests/DPMRuntimeHostCoreTests/FixtureLifecycleTests.swift`: codec boundaries, proof rejection cases, fixture subprocess, raw stdout frame validation, process exit, EOF, and parallel stdout/stderr drainage under 256 KiB stderr load.
- `D2-B1-FIXTURE-REPORT.md`: this evidence and Jev audit record.

## Test and build results

Command:

```sh
env TMPDIR=/private/tmp CLANG_MODULE_CACHE_PATH=/private/tmp/d2b1-swift-module-cache \
  swift test --scratch-path /private/tmp/d2b1-swiftpm
```

Baseline before this follow-up: Swift Build succeeded and all 12 then-existing Swift Testing tests passed. After the scoped changes below, the affected suite was run with:

```sh
env TMPDIR=/private/tmp CLANG_MODULE_CACHE_PATH=/private/tmp/d2b1-swift-module-cache \
  swift test --scratch-path /private/tmp/d2b1-swiftpm --filter FixtureLifecycleTests
```

Final result: `Build complete! (0.79s)`; Testing Library 1902; all 7 `FixtureLifecycleTests` passed. This build recompiled `FixtureLifecycle.swift`, relinked `dpm-runtime-host`, compiled the tests, and relinked the package test runner. SwiftPM's legacy XCTest summary says `Executed 0 tests`; the Swift Testing runner then discovered and passed all 7 selected tests.

Concrete coverage: `strictLengthPrefixedCodecAcceptsOnlyOneCompleteObject` (complete, concatenated, zero-length, oversized frames); `onlyAckZeroExitAndEOFProveFixtureCleanShutdown` (missing ACK, missing exit, missing EOF, nonzero exit, wrong generation); `fixtureCleanShutdownDrainsBothStreamsAndChecksExitAndEOF` (real Process, protocol directions, stderr pressure); `ackWithoutExitTimesOutCleansOnlyFixtureAndCannotBeClean`; `rejectsNonzeroExitAndIncompleteStdoutFrame`; `oldGenerationAndWrongSequenceCannotProveClean`; `aNewFixtureGenerationDoesNotClearBusinessUnknown`.

An earlier test run failed because the test resolved the fixture path one directory too high. After fixing the path, a 256 KiB stderr stress run showed only 65,536 bytes captured because the fixture ACKed/exited before the stderr write callback. The fixture now waits for that callback; final test captured exactly 262,144 stderr bytes and passed.

An initial un-escalated SwiftPM invocation could not initialize compiler cache under `~/.cache/clang`; final commands used approved escalation with cache and scratch paths under `/private/tmp`.

## Raw lifecycle evidence

The passing subprocess test sent two frames from Swift on **stdin to the fixture** in this order:

```json
{"generation":"test-generation-7","instanceId":"fixture-instance-9","sequence":1,"type":"hello"}
{"generation":"test-generation-7","instanceId":"fixture-instance-9","sequence":2,"type":"shutdown"}
```

The fixture emitted one frame **on stdout back to Swift**. Request and response directions have independent sequences: requests were 1 then 2; the first response ACK was 1. The final ACK UTF-8 JSON was 137 bytes (4-byte header `00 00 00 89`):

```json
{"type":"shutdown_ack","generation":"test-generation-7","instanceId":"fixture-instance-9","sequence":1,"result":"FIXTURE_CLEAN_SHUTDOWN"}
```

Observed by the test: stdout reached EOF; child termination status was `0`; stderr reached EOF with exactly `262144` bytes drained; timeout was false. The proof code accepted this tuple. No MCP or Illustrator process was launched.

Failure-path process traces from the final run:

- ACK then stays alive: timeout after 0.2 seconds; ACK was present; fixture-only TERM cleanup produced child exit status `15`; stdout reached EOF; timedOut was true; clean assessment rejected.
- Nonzero exit: ACK was present, stdout EOF observed, child exit status `73`; clean assessment rejected.
- Truncated stdout: bytes `00 00 00 0a 7b 7d` (declares 10 payload bytes, contains 2), child exit status `0`, EOF observed; frame decode rejected.
- Every launched test fixture is waited to a termination event. On timeout the helper sends TERM only to this Node fixture; after 250 ms it sends KILL only to that fixture if still running, then waits for the termination event. The independent timeout flag is also passed into proof assessment, so even an ACK + EOF + exit 0 tuple is rejected when timed out.

## Jev audit record

The local TypeSafe skill says to express a judgment with `instructions` and define answer space through `criteria`, but doesn't define the connector's required `type` field. Initial tool attempts without `type`, and a Noul attempt with criteria, returned `invalid_question_field` / `invalid_question_criteria`. The live API reference indicated `type` is required and Noul omits `criteria`; the successful connector probe confirmed this exact shape. (The reference page identifies itself as an independent guide, so the actual Jev tool success is the schema validation evidence.)

Minimal request:

```json
{"state":"2 follows 1.","questions":{"format_probe":{"type":"noul","instructions":"Is 2 exactly one greater than 1?"}}}
```

Raw result:

```json
{"ok":true,"model":"jev-1.14.0","answers":{"format_probe":{"type":"noul","noul":0.99}},"usage":{"input_tokens":281,"output_tokens":21}}
```

The successful A–E request used a redacted state summary of the fixture proof conditions, timeout cleanup, request/response direction sequences, and reducer separation. Each question had `{ "type": "noul", "instructions": "..." }`; questions asked whether the listed failure **can** occur. Raw result:

Exact request:

```json
{
  "state": {
    "implementation": "D2-B1 fixture-only lifecycle, no MCP integration. Swift FixtureShutdownProof accepts clean only when stdoutEOF=true, exitCode==0, ACK is present with exact keys, matching generation and instanceId, type shutdown_ack, ACK-direction sequence exactly 1, result FIXTURE_CLEAN_SHUTDOWN. Swift fixture test now waits on a termination semaphore for a 3s deadline; on timeout it sends terminate only to this fixture process, waits 250ms, sends SIGKILL to that process if needed, then waits for its termination event and drains both streams. Any timeout flag disqualifies clean. Node fixture mode HANG_AFTER_ACK sends ACK but keeps stdout/process alive. Nonzero mode exits 73. Truncated mode emits a declared 10-byte frame with only two payload bytes then exits 0. Requests from Swift stdin: hello seq1, shutdown seq2. Fixture ACK is stdout reverse direction seq1. Process emits ACK with current generation and instance. Existing UI RuntimeStatusReducer has an in-memory unknownLatched flag per reducer value, so a fresh reducer starts unlatched; fixture lifecycle code has no reference to reducer or business statuses."
  },
  "questions": {
    "A": {"type":"noul","instructions":"Based only on the described code and tests, can an ACKed fixture that remains alive after ACK be incorrectly reported as clean shutdown?"},
    "B": {"type":"noul","instructions":"Based only on the described timeout path, can a timed-out fixture be returned as clean or READY after fixture-only termination cleanup?"},
    "C": {"type":"noul","instructions":"Based on the described separation, does starting a new fixture generation itself clear an existing business UNKNOWN state?"},
    "D": {"type":"noul","instructions":"Based on the described implementation, can a late callback from an old fixture generation overwrite the current failure terminal state?"},
    "E": {"type":"noul","instructions":"Based only on the proof conditions, can missing stdout EOF still produce a clean fixture result?"}
  }
}
```

```json
{"ok":true,"model":"jev-1.14.0","answers":{"A":{"type":"noul","noul":0.19},"B":{"type":"noul","noul":0.08},"C":{"type":"noul","noul":0.13},"D":{"type":"noul","noul":0.13},"E":{"type":"noul","noul":0.06}},"usage":{"input_tokens":668,"output_tokens":84}}
```

These are Jev's probabilities for “can”, not source proofs. Four earlier invalid-shape calls returned the same raw response:

```json
{"ok":false,"error":"request_format_error","detail":"invalid_question_field"}
```

An empty `questions` object returned `{"ok":false,"error":"request_format_error","detail":"invalid_question_count"}`. Earlier shape-probe calls that omitted `type` or supplied Noul criteria returned `invalid_question_field` or `invalid_question_criteria`; the successful request above is the accepted schema. Manual and test-backed findings for the requested cases:

1. **A — ACK then not exit:** Jev `0.19` for “can false clean”; final hang test observed timeout + ACK + exit 15 + EOF and rejects. This is now covered.
2. **B — timeout then READY/clean:** Jev `0.08`; `timedOut` is a proof input and immediately rejects, independent of later exit/EOF evidence. No READY state is produced by fixture protocol.
3. **C — new generation clears business UNKNOWN:** Jev `0.13`; a new-generation fixture test leaves the separate reducer's UNKNOWN snapshot unchanged. No fixture-to-business status call exists.
4. **D — old callback overrides failure terminal:** Jev `0.13`; the fixture path has no asynchronous status callback or failure-terminal mutation hook. Old generation ACK proof is rejected by generation mismatch. No callback race is implemented or claimed.
5. **E — missing EOF reports clean:** Jev `0.06`; direct proof test rejects EOF false; process tests collect stdout through EOF before any proof call.
6. **stderr blockage:** stdout and stderr are drained concurrently in the fixture test. The 256 KiB stderr case passed. This is bounded fixture evidence, not unbounded output assurance.
7. **False PASS:** failures (timeout, exit 73, truncated frame, stale generation, wrong ACK sequence) each have explicit rejecting tests. It remains a controlled fixture harness, not evidence about MCP topology.

## Acceptance boundary and remaining issues

**`D2_B1_FIXTURE_PASS`: YES**, limited to the Node fixture protocol and its bounded child-process shutdown tests. Only `FIXTURE_CLEAN_SHUTDOWN` was demonstrated. No claim is made for `MCP_CLEAN`, `OWNER_RELEASED`, `BUSINESS_READY`, or `UNKNOWN_RECOVERED`. Existing gates remain `J4 BLOCKED`, `J5-J7 NOT ACCEPTED`, `HANDOFF_BLOCKED`, `RECOVERY_PROOF_BLOCKED`, and `FORMAL_INTEGRATION_NOT_READY`.

Remaining risks: the reducer's UNKNOWN latch remains per object and is not durable across newly constructed business UI state; this work only proves fixture startup/shutdown cannot itself change it. Jev probabilities are advisory and cannot replace source/test evidence. The timeout/cleanup helper is test-only and has no real MCP Runtime integration. No commit, merge, or release was made.
