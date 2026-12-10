import AppKit
import SwiftUI

private final class CenteredActivationTextFieldCell: NSTextFieldCell {
  private func verticallyCentered(_ rect: NSRect) -> NSRect {
    let lineHeight = ceil((font?.ascender ?? 0) - (font?.descender ?? 0) + 2)
    let height = min(rect.height, max(1, lineHeight))
    return NSRect(x: rect.minX, y: rect.midY - height / 2, width: rect.width, height: height)
  }
  override func drawingRect(forBounds rect: NSRect) -> NSRect { verticallyCentered(super.drawingRect(forBounds: rect)) }
  override func draw(withFrame cellFrame: NSRect, in controlView: NSView) {
    drawInterior(withFrame: verticallyCentered(cellFrame), in: controlView)
  }
  override func edit(withFrame rect: NSRect, in controlView: NSView, editor: NSText, delegate: Any?, event: NSEvent?) { super.edit(withFrame: verticallyCentered(rect), in: controlView, editor: editor, delegate: delegate, event: event) }
  override func select(withFrame rect: NSRect, in controlView: NSView, editor: NSText, delegate: Any?, start selStart: Int, length selLength: Int) { super.select(withFrame: verticallyCentered(rect), in: controlView, editor: editor, delegate: delegate, start: selStart, length: selLength) }
}

struct ActivationInputModel: Equatable {
  var characters = Array(repeating: "", count: 8)
  static func normalize(_ value: String) -> String { String(value.uppercased().filter { $0.isASCII && ($0.isLetter || $0.isNumber) }.prefix(8)) }
  mutating func paste(_ value: String) { let input = Array(Self.normalize(value)); for index in characters.indices { characters[index] = index < input.count ? String(input[index]) : "" } }
  mutating func backspace(at index: Int) -> Int { guard index > 0, characters[index].isEmpty else { return index }; characters[index - 1] = ""; return index - 1 }
}

@MainActor private final class ActivationInputContainer: NSView {
  var layoutHandler: ((CGRect) -> Void)?
  override var intrinsicContentSize: NSSize { NSSize(width: NSView.noIntrinsicMetric, height: NSView.noIntrinsicMetric) }
  override func layout() { super.layout(); layoutHandler?(bounds) }
}

struct ActivationCodeInput: NSViewRepresentable {
  @Binding var characters: [String]
  func makeCoordinator() -> Coordinator { Coordinator(parent: self) }
  func makeNSView(context: Context) -> NSView {
    let container = ActivationInputContainer()
    context.coordinator.install(in: container)
    container.layoutHandler = { [weak coordinator = context.coordinator] bounds in coordinator?.layout(in: bounds) }
    return container
  }
  func updateNSView(_ view: NSView, context: Context) {
    context.coordinator.parent = self
    context.coordinator.updateFields()
    context.coordinator.layout(in: view.bounds)
  }

  @MainActor final class Coordinator: NSObject, NSTextFieldDelegate {
    var parent: ActivationCodeInput
    var fields: [NSTextField] = []
    private var separator: NSTextField?
    private var applying = false
    fileprivate var editingIndex: Int?
    init(parent: ActivationCodeInput) { self.parent = parent }
    func install(in container: NSView) {
      for index in 0..<8 {
        let field = NSTextField()
        field.cell = CenteredActivationTextFieldCell()
        field.tag = index; field.delegate = self; field.alignment = .center; field.cell?.alignment = .center; field.font = .systemFont(ofSize: 20, weight: .medium)
        field.maximumNumberOfLines = 1; field.usesSingleLineMode = true; field.controlSize = .regular; field.focusRingType = .none
        field.isBezeled = false; field.isBordered = false; field.drawsBackground = false
        field.wantsLayer = true; field.layer?.backgroundColor = NSColor.textBackgroundColor.cgColor; field.layer?.cornerRadius = 7; field.layer?.borderWidth = 1; field.layer?.borderColor = NSColor.separatorColor.withAlphaComponent(0.45).cgColor; field.layer?.masksToBounds = true
        field.isEditable = true; field.isSelectable = true; field.isEnabled = true
        container.addSubview(field); fields.append(field)
      }
      let dash = NSTextField(labelWithString: "—"); dash.alignment = .center; dash.textColor = .secondaryLabelColor; container.addSubview(dash); separator = dash
      updateFields()
    }
    func layout(in bounds: CGRect) {
      guard bounds.width > 0, bounds.height > 0 else { return }
      let source = ActivationGeometry.inputBounds; let xScale = bounds.width / source.width; let yScale = bounds.height / source.height
      for index in fields.indices { fields[index].frame = CGRect(x: (ActivationGeometry.fieldXs[index] - source.x) * xScale, y: 0, width: ActivationGeometry.fieldWidth * xScale, height: ActivationGeometry.fieldHeight * yScale); fields[index].font = .systemFont(ofSize: 20 * min(xScale, yScale), weight: .medium) }
      if let separator { let s = ActivationGeometry.separator; separator.frame = CGRect(x: (s.x - source.x) * xScale, y: (s.y - source.y) * yScale, width: s.width * xScale, height: max(12, 18 * yScale)) }
    }
    func controlTextDidBeginEditing(_ notification: Notification) {
      guard let field = notification.object as? NSTextField else { return }; editingIndex = field.tag
      field.alignment = .center
      field.cell?.alignment = .center
      field.currentEditor()?.alignment = .center
    }
    func controlTextDidEndEditing(_ notification: Notification) { guard notification.object is NSTextField else { return }; editingIndex = nil; updateFields() }
    func controlTextDidChange(_ notification: Notification) {
      guard !applying, let field = notification.object as? NSTextField else { return }
      let value = ActivationInputModel.normalize(field.stringValue)
      if value.count > 1 { var model = ActivationInputModel(characters: parent.characters); model.paste(value); parent.characters = model.characters; updateFields(); focus(min(value.count, 7)); return }
      applying = true; field.stringValue = value; applying = false; parent.characters[field.tag] = value
      if !value.isEmpty { focus(min(field.tag + 1, 7)) }
    }
    func control(_ control: NSControl, textView: NSTextView, doCommandBy selector: Selector) -> Bool {
      if selector == #selector(NSResponder.deleteBackward(_:)), let field = control as? NSTextField, field.stringValue.isEmpty, field.tag > 0 { var model = ActivationInputModel(characters: parent.characters); let target = model.backspace(at: field.tag); parent.characters = model.characters; updateFields(); focus(target); return true }
      return false
    }
    func control(_ control: NSControl, textShouldBeginEditing textObject: NSText) -> Bool {
      return true
    }
    func updateFields() { applying = true; for index in fields.indices where index != editingIndex { fields[index].stringValue = parent.characters.indices.contains(index) ? parent.characters[index] : "" }; applying = false }
    func focus(_ index: Int) {
      guard fields.indices.contains(index), let window = fields[index].window else { return }
      window.makeFirstResponder(fields[index])
    }
  }
}

struct ActivationWindowConfigurator: NSViewRepresentable { func makeNSView(context: Context) -> NSView { let view = NSView(); DispatchQueue.main.async { guard let window = view.window else { return }; window.titleVisibility = .hidden; window.titlebarAppearsTransparent = true; window.styleMask.insert(.fullSizeContentView); window.isOpaque = false; window.backgroundColor = .clear; window.standardWindowButton(.zoomButton)?.isHidden = true
    }; return view }; func updateNSView(_ view: NSView, context: Context) {} }
