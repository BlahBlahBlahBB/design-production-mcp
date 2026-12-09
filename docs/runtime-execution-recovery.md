# Recovering an unresolved Illustrator write

An `UNKNOWN` tool result means the write may already have taken effect. The MCP reply includes a call ID and recovery guidance. Keep that ID and inspect the original file or output without making changes. The existing `illustrator_status` tool reports whether writes are blocked and shows the relevant call ID. The original MCP session can also see a follow-up status for a supported write confirmed by late evidence.

Review the intended changes and what actually exists. Check the document identity, affected objects and saved outputs. For a managed work copy, also review the MASTER identity and the attempted WORK COPY. Confirm that the original Runtime is stopped and quit Illustrator after inspecting the target. Handle any unsaved work through Illustrator. Launch the recovery command from the same Runtime installation and state domain.

```sh
node dist/src/executor/recover-execution.js --execution-id <call-id> --document-reviewed
```

`--document-reviewed` is the local operator's explicit confirmation that they verified the document and the outputs. The command independently checks the pending call ID, the original Runtime PID, the Illustrator process and any native launcher using the pending request directory. It refuses when any of these checks is inconclusive or an execution is still running. A successful recovery cleans up that request directory and releases the write fence. It leaves the existing MASTER and WORK COPY authorization rules in effect.

The command must run with the original state root. Standalone Runtime defaults to `~/.dpm-execution-v1`. A managed application may set a private child home, in which case use its `.dpm-execution-v1` directory. If the Runtime was started with `DPM_EXECUTION_STATE_DIR`, use the same absolute directory. Operate on the pending ID displayed by that Runtime. The command does not reopen design files.

When resuming work, submit a fresh request only for the changes you have verified are still needed. Preserved `PARTIAL` responses retain the original per-object results. Review any failed members before repeating operations. Keep the pending state intact while investigating. Waiting, checking an empty selection or restarting the Runtime does not establish that an earlier write stopped.

The state directory stores a single minimal pending record and a private directory for that execution. An unconfirmed directory may contain original request data and stays outside ordinary shutdown cleanup. Never share it as diagnostic output. The 350 ms verification window applies to passive result probing. It does not give a time after which a write can be retried safely.
