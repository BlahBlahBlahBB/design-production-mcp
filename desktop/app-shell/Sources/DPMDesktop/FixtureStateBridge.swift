import DPMRuntimeHostCore

// Compile-time cross-module integration point; constructing this starts no process.
func fixtureStateStream(_ manager: FixtureSessionManager) async -> AsyncStream<FixtureSessionManager.StateSnapshot> {
  await manager.stateUpdates()
}
