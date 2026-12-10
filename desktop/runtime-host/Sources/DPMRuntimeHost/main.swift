import DPMRuntimeHostCore

@main
struct DPMRuntimeHost {
  static func main() async {
    await RuntimeHostCommandLine.run(arguments: Array(CommandLine.arguments.dropFirst()))
  }
}
