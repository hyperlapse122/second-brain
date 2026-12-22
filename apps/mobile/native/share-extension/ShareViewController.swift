import UIKit

/// Saves what was shared and closes by itself. There is nothing to fill in: the owner tidies up later in the Inbox.
final class ShareViewController: UIViewController {
  private let spinner = UIActivityIndicatorView(style: .large)
  private let symbol = UIImageView()
  private let message = UILabel()
  private let closeButton = UIButton(configuration: .filled())
  private var started = false

  private static let accent = UIColor { traits in
    traits.userInterfaceStyle == .dark
      ? UIColor(red: 0xb7 / 255, green: 0x9c / 255, blue: 0xf0 / 255, alpha: 1)
      : UIColor(red: 0x72 / 255, green: 0x57 / 255, blue: 0xbd / 255, alpha: 1)
  }

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .systemBackground
    view.tintColor = Self.accent
    // Closing the sheet would end the process in the middle of the save.
    isModalInPresentation = true

    symbol.preferredSymbolConfiguration = UIImage.SymbolConfiguration(textStyle: .largeTitle)
    symbol.isHidden = true
    symbol.isAccessibilityElement = false
    message.font = .preferredFont(forTextStyle: .headline)
    message.adjustsFontForContentSizeCategory = true
    message.textAlignment = .center
    message.numberOfLines = 0
    message.text = "저장하는 중이에요"
    closeButton.configuration?.title = "닫기"
    closeButton.configuration?.cornerStyle = .capsule
    closeButton.configuration?.buttonSize = .large
    closeButton.isHidden = true
    closeButton.addAction(UIAction { [weak self] _ in self?.finish() }, for: .primaryActionTriggered)
    spinner.startAnimating()

    let stack = UIStackView(arrangedSubviews: [spinner, symbol, message, closeButton])
    stack.axis = .vertical
    stack.alignment = .center
    stack.spacing = 16
    stack.translatesAutoresizingMaskIntoConstraints = false
    let scroll = UIScrollView()
    scroll.translatesAutoresizingMaskIntoConstraints = false
    scroll.addSubview(stack)
    view.addSubview(scroll)
    let safe = view.safeAreaLayoutGuide
    NSLayoutConstraint.activate([
      scroll.topAnchor.constraint(equalTo: safe.topAnchor),
      scroll.bottomAnchor.constraint(equalTo: safe.bottomAnchor),
      scroll.leadingAnchor.constraint(equalTo: safe.leadingAnchor),
      scroll.trailingAnchor.constraint(equalTo: safe.trailingAnchor),
      stack.leadingAnchor.constraint(equalTo: scroll.frameLayoutGuide.leadingAnchor, constant: 24),
      stack.trailingAnchor.constraint(equalTo: scroll.frameLayoutGuide.trailingAnchor, constant: -24),
      stack.topAnchor.constraint(greaterThanOrEqualTo: scroll.contentLayoutGuide.topAnchor, constant: 24),
      stack.bottomAnchor.constraint(lessThanOrEqualTo: scroll.contentLayoutGuide.bottomAnchor, constant: -24),
      scroll.contentLayoutGuide.heightAnchor.constraint(greaterThanOrEqualTo: scroll.frameLayoutGuide.heightAnchor),
      stack.centerYAnchor.constraint(equalTo: scroll.contentLayoutGuide.centerYAnchor),
    ])
  }

  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    if started { return }
    started = true
    DispatchQueue.main.asyncAfter(deadline: .now() + 10) { [weak self] in self?.offerClose() }
    let inputs = extensionContext?.inputItems as? [NSExtensionItem] ?? []
    Task.detached(priority: .userInitiated) { [weak self] in
      let outcome = await Self.save(inputs)
      await self?.show(outcome)
    }
  }

  private struct Outcome {
    var saved = 0
    var errors: [ShareError] = []
    var signedIn = false
  }

  /// Queue the items before any network request.
  private static func save(_ inputs: [NSExtensionItem]) async -> Outcome {
    let store = try? SharedSession.live()
    let state = try? store?.read()
    let destination = state == nil ? (try? SessionKeychain.legacyDestination.read(ShareDestination.self)) : state?.destination
    let read = await ShareReader.read(inputs)
    var outcome = Outcome(errors: read.errors, signedIn: destination != nil)
    var queued: [(item: SharedItem, file: URL?)] = []
    for item in read.items {
      do {
        queued.append((item, try ShareQueue.write(item, destination: destination)))
      } catch {
        outcome.errors.append(.storage)
      }
    }
    outcome.saved = queued.count
    if let store, let state, let destination, !queued.isEmpty,
       let fresh = try? await store.fresh(marginMs: 30_000, expectedId: state.id) {
      await ShareUpload.start(queued, destination: destination, store: store, expectedId: fresh.id)
    }
    return outcome
  }

  /// The app shared from can take forever to hand over a file, so there is a way out in the end.
  private func offerClose() {
    guard isModalInPresentation else { return }
    message.text = "아직 저장하는 중이에요\n지금 닫으면 저장하지 못할 수 있어요"
    closeButton.isHidden = false
    UIAccessibility.post(notification: .layoutChanged, argument: message)
  }

  private func show(_ outcome: Outcome) {
    isModalInPresentation = false
    closeButton.isHidden = true
    spinner.stopAnimating()
    let failed = outcome.saved == 0 || !outcome.errors.isEmpty
    symbol.image = UIImage(systemName: failed ? "exclamationmark.triangle.fill" : "tray.and.arrow.down.fill")
    symbol.isHidden = false

    var lines: [String] = []
    if outcome.saved > 0 {
      let count = outcome.saved > 1 ? "\(outcome.saved)개를 " : ""
      lines.append(outcome.signedIn ? "기기에 \(count)저장했어요" : "\(count)저장했어요. 앱에서 로그인하면 보내요")
    }
    if outcome.errors.contains(.tooLarge) { lines.append("10MB보다 큰 파일은 저장하지 못했어요") }
    if outcome.errors.contains(.unsupported) { lines.append("읽을 수 없는 형식은 저장하지 못했어요") }
    if outcome.errors.contains(.storage) || outcome.errors.contains(.unreadable) { lines.append("일부를 읽거나 저장하지 못했어요") }
    if lines.isEmpty { lines.append("저장할 수 있는 내용이 없어요") }
    message.text = lines.joined(separator: "\n")
    UIAccessibility.post(notification: .announcement, argument: message.text)

    // A failure stays until it is read. Success closes itself.
    if failed {
      closeButton.isHidden = false
      UIAccessibility.post(notification: .layoutChanged, argument: closeButton)
    } else {
      DispatchQueue.main.asyncAfter(deadline: .now() + (UIAccessibility.isVoiceOverRunning ? 3 : 1.2)) { [weak self] in self?.finish() }
    }
  }

  private func finish() {
    extensionContext?.completeRequest(returningItems: nil)
  }
}
