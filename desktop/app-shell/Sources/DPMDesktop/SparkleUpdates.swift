#if DPM_PRODUCT_BUILD
import Combine
import Foundation
import Sparkle

@MainActor
final class SparkleUpdates: NSObject, ObservableObject, SPUUpdaterDelegate {
  private var controller: SPUStandardUpdaterController?
  private var launchLanguage: String?

  @Published private(set) var canCheck = false
  @Published private(set) var automaticallyChecks = true

  func start(preference: String) {
    guard controller == nil, Bundle.main.object(forInfoDictionaryKey: "SUFeedURL") != nil else { return }
    let defaults = UserDefaults.standard
    let appLanguages = Bundle.main.bundleIdentifier.flatMap {
      defaults.persistentDomain(forName: $0)?["AppleLanguages"] as? [String]
    }
    launchLanguage = Self.driverLanguage(for: appLanguages?.first ?? Self.systemLanguage)
    Self.persistLanguage(preference)

    let controller = SPUStandardUpdaterController(startingUpdater: true, updaterDelegate: self, userDriverDelegate: nil)
    self.controller = controller
    let updater = controller.updater
    updater.publisher(for: \.canCheckForUpdates).assign(to: &$canCheck)
    updater.publisher(for: \.automaticallyChecksForUpdates).assign(to: &$automaticallyChecks)
  }

  func allowedChannels(for updater: SPUUpdater) -> Set<String> { ["preview"] }

  func setAutomaticallyChecks(_ enabled: Bool) {
    controller?.updater.automaticallyChecksForUpdates = enabled
  }

  func check(preference: String) -> Bool {
    guard launchLanguage == Self.selectedDriverLanguage(preference) else { return false }
    controller?.checkForUpdates(nil)
    return true
  }

  static func persistLanguage(_ preference: String) {
    let defaults = UserDefaults.standard
    switch AppLanguage(rawValue: preference) ?? .system {
    case .chinese: defaults.set(["zh_CN", "zh-Hans", "en"], forKey: "AppleLanguages")
    case .english: defaults.set(["en"], forKey: "AppleLanguages")
    case .system: defaults.removeObject(forKey: "AppleLanguages")
    }
  }

  private static var systemLanguage: String {
    let languages = UserDefaults.standard.persistentDomain(forName: UserDefaults.globalDomain)?["AppleLanguages"] as? [String]
    return languages?.first ?? Locale.preferredLanguages.first ?? Locale.current.identifier
  }

  private static func selectedDriverLanguage(_ preference: String) -> String {
    switch AppLanguage(rawValue: preference) ?? .system {
    case .chinese: "zh_CN"
    case .english: "en"
    case .system: driverLanguage(for: systemLanguage)
    }
  }

  private static func driverLanguage(for language: String) -> String {
    Locale(identifier: language).language.languageCode?.identifier == "zh" ? "zh_CN" : "en"
  }
}
#endif
