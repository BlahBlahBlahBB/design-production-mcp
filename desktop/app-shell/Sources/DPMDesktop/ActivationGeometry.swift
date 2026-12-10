import CoreGraphics

/// P4B-approved v14 activation SVG: 1576×1074 canvas with its final 60% group transform.
enum ActivationGeometry {
  static let modalSize = CGSize(width: 520, height: 336)
  static let canvas = CGSize(width: 1576, height: 1074)
  struct Rect { let x: CGFloat; let y: CGFloat; let width: CGFloat; let height: CGFloat }
  static let card = Rect(x: 374.6, y: 275.4, width: 824.4, height: 511.8)
  static let panel = Rect(x: 412.4, y: 409.8, width: 748.8, height: 282)
  static let title = CGPoint(x: 788, y: 344.4)
  static let deviceLabel = CGPoint(x: 788, y: 455.4)
  static let deviceCode = CGPoint(x: 788, y: 494.4)
  static let entryLabel = CGPoint(x: 788, y: 556.2)
  static let inputBounds = Rect(x: 551.6, y: 583.8, width: 470.4, height: 58.8)
  static let fieldWidth: CGFloat = 42.6
  static let fieldHeight: CGFloat = 58.8
  static let fieldXs: [CGFloat] = [551.6, 606.8, 662, 717.2, 813.8, 869, 924.2, 979.4]
  static let separator = Rect(x: 776, y: 611.2, width: 23.4, height: 1.2)
  static let button = Rect(x: 650.6, y: 712.8, width: 272.4, height: 47.4)

  /// Maps the approved, transformed SVG card into the fixed native sheet.
  static let scale = modalSize.width / card.width
  static func x(_ sourceX: CGFloat) -> CGFloat { (sourceX - card.x) * scale }
  static func y(_ sourceY: CGFloat) -> CGFloat { (sourceY - card.y) * scale }
  static func width(_ sourceWidth: CGFloat) -> CGFloat { sourceWidth * scale }
  static func height(_ sourceHeight: CGFloat) -> CGFloat { sourceHeight * scale }

  // Visual-only polish values, retaining the approved centered composition.
  static let polishedPanelTop: CGFloat = 80
  static let polishedPanelSize = CGSize(width: 488, height: 182)
  static let polishedInputScale: CGFloat = scale * 1.1
  static let polishedInputSize = CGSize(width: inputBounds.width * polishedInputScale, height: inputBounds.height * polishedInputScale)
  static let polishedButtonSize = CGSize(width: 172, height: 34)
  static let polishedButtonCenterY: CGFloat = 299
}
