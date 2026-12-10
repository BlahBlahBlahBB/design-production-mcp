# R7 Minimum Product Acceptance Checklist

Candidate under test: local DPM Desktop 1.1.0 Build 9 / Runtime 0.6.0. These are planned checks only; R6-D did not perform real GUI or Illustrator design operations.

- [ ] A. Launch candidate Desktop GUI and connect the MCP client; capture app/runtime identity and logs.
- [ ] B. From Codex MCP client, initialize and invoke representative read/write tools.
- [ ] C. Illustrator normal read/write on disposable test documents; verify native readback and saved state.
- [ ] D. Execute one 145-target batch; count MCP requests, native dispatches, changed targets, non-target mutations, elapsed time and recovery behavior.
- [ ] E. Run Smart Text auto-layout; capture discovery/apply/verify/restore stages, formatting and ownership/protection outcomes.
- [ ] F. Exercise multiple documents, document tokens and object provenance, including wrong-document rejection and duplicate/foreign object identities.
- [ ] G. Save, export and visual preview on disposable files; verify file hashes and reopen results.
- [ ] H. Induce bounded failures and validate PARTIAL/UNKNOWN persistence and operator recovery experience without retrying uncertain writes.
- [ ] I. Measure large-text operations under matched document/parameter conditions and record end-to-end latency.
- [ ] J. Verify candidate upgrade/rollback compatibility in an isolated install, including appcast/signature policy without publishing.

R7 safety prerequisite: use isolated state and disposable documents; confirm no production design files are open and no concurrent Illustrator operator is active. Do not interpret this checklist as completed acceptance.
