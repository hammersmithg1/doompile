import UIKit
import UniformTypeIdentifiers

/// One item, one destination. The host app imports it into its ordinary
/// daily document even if the share sheet was used without a network.
final class ShareViewController: UIViewController, UITextViewDelegate {
    private let save = UIButton(type: .system)
    private let message = UITextView()
    private let thumbnail = UIImageView()
    private let status = UILabel()
    private var owner: String?
    private var photo: Data?
    private var ready = false
    private var finishing = false

    override func viewDidLoad() {
        super.viewDidLoad()
        preferredContentSize = CGSize(width: 414, height: 345)
        view.backgroundColor = .systemBackground
        let close = UIButton(type: .system)
        close.setTitle("Отмена", for: .normal)
        close.setTitleColor(.label, for: .normal)
        close.addTarget(self, action: #selector(cancel), for: .touchUpInside)
        close.accessibilityIdentifier = "share-cancel"
        let heading = UILabel()
        heading.text = "Инбокс"
        heading.textAlignment = .center
        heading.font = .preferredFont(forTextStyle: .headline)
        heading.adjustsFontForContentSizeCategory = true
        save.configuration = .filled()
        save.configuration?.baseBackgroundColor = UIColor(red: 0.83, green: 0.98, blue: 0.21, alpha: 1)
        save.configuration?.baseForegroundColor = .black
        save.configuration?.cornerStyle = .capsule
        save.configuration?.title = "Сохранить"
        save.isEnabled = false
        save.accessibilityIdentifier = "share-save"
        save.addTarget(self, action: #selector(submit), for: .touchUpInside)
        let header = UIStackView(arrangedSubviews: [close, heading, save])
        header.spacing = 10
        header.alignment = .center
        heading.setContentHuggingPriority(.defaultLow, for: .horizontal)
        heading.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        message.delegate = self
        message.font = .preferredFont(forTextStyle: .body)
        message.adjustsFontForContentSizeCategory = true
        message.accessibilityIdentifier = "share-text"
        message.accessibilityLabel = "Сообщение или подпись"
        message.backgroundColor = .secondarySystemBackground
        message.textContainerInset = UIEdgeInsets(top: 14, left: 10, bottom: 14, right: 10)
        message.layer.cornerRadius = 16
        message.isEditable = false
        thumbnail.layer.cornerRadius = 12
        thumbnail.clipsToBounds = true
        thumbnail.isHidden = true
        thumbnail.contentMode = .scaleAspectFit
        thumbnail.accessibilityLabel = "Выбранное фото"
        thumbnail.isAccessibilityElement = true
        let editor = UIStackView(arrangedSubviews: [thumbnail, message])
        editor.spacing = 10
        let width = thumbnail.widthAnchor.constraint(equalToConstant: 94)
        width.priority = .defaultHigh
        width.isActive = true
        status.text = "Открываю…"
        status.font = .preferredFont(forTextStyle: .footnote)
        status.adjustsFontForContentSizeCategory = true
        status.textColor = .secondaryLabel
        status.numberOfLines = 0
        let group = UIStackView(arrangedSubviews: [header, editor, status])
        group.translatesAutoresizingMaskIntoConstraints = false
        group.axis = .vertical
        group.spacing = 14
        view.addSubview(group)
        let safe = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            header.heightAnchor.constraint(greaterThanOrEqualToConstant: 44),
            group.leadingAnchor.constraint(equalTo: safe.leadingAnchor, constant: 18),
            group.trailingAnchor.constraint(equalTo: safe.trailingAnchor, constant: -18),
            group.topAnchor.constraint(equalTo: safe.topAnchor, constant: 14),
            group.bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor, constant: -16)
        ])
        guard let owner = try? SharedInbox.destination() else {
            status.text = "Открой Doompile и войди в аккаунт, затем выбери «Поделиться» ещё раз."
            return
        }
        self.owner = owner
        Task { await loadInput() }
    }

    private func loadInput() async {
        let items = extensionContext?.inputItems.compactMap { $0 as? NSExtensionItem } ?? []
        let providers = items.flatMap { $0.attachments ?? [] }
        var values: [String] = []
        func append(_ value: String?) {
            guard let text = value?.trimmingCharacters(in: .whitespacesAndNewlines),
                  !text.isEmpty, !values.contains(text) else { return }
            values.append(text)
        }
        for item in items { append(item.attributedContentText?.string) }
        guard providers.count <= 5, providers.filter({ $0.hasItemConformingToTypeIdentifier(UTType.image.identifier) }).count <= 1 else {
            status.text = "Выбери одно фото, текст или ссылку."
            return
        }
        do {
            for provider in providers {
                if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier),
                   !provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier),
                   let raw = try await provider.loadItem(forTypeIdentifier: UTType.url.identifier, options: nil) as? URL,
                   let scheme = raw.scheme?.lowercased(), ["https","http"].contains(scheme) {
                    append(raw.absoluteString)
                } else if provider.hasItemConformingToTypeIdentifier(UTType.image.identifier) {
                    let bytes: Data? = await withCheckedContinuation { reply in
                        provider.loadFileRepresentation(forTypeIdentifier: UTType.image.identifier) { url, _ in
                            // The temporary URL expires when the callback returns.
                            reply.resume(returning: url.flatMap { PhotoData.encode($0, maxPixelSize: 1920) })
                        }
                    }
                    guard let bytes, let image = UIImage(data: bytes) else { throw CocoaError(.fileReadCorruptFile) }
                    photo = bytes
                    thumbnail.image = image
                    thumbnail.isHidden = false
                } else if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) {
                    let raw = try await provider.loadItem(forTypeIdentifier: UTType.plainText.identifier, options: nil)
                    if let data = raw as? Data { append(String(data: data, encoding: .utf8)) }
                    else { append(raw as? String) }
                }
            }
            guard !values.isEmpty || photo != nil else { throw CocoaError(.fileReadUnknown) }
            message.text = values.joined(separator: "\n\n")
            message.isEditable = true
            ready = true
            textViewDidChange(message)
        } catch {
            status.text = "Не удалось открыть материал. Выбери одно фото, ссылку или текст."
        }
    }

    func textViewDidChange(_ textView: UITextView) {
        let text = textView.text.trimmingCharacters(in: .whitespacesAndNewlines)
        let fits = text.utf16.count <= SharedInbox.limit
        save.isEnabled = ready && fits && (!text.isEmpty || photo != nil)
        status.text = fits
            ? "Сегодня · Сохранится на iPhone. Синхронизация при открытии Doompile."
            : "Сократи сообщение до 8192 символов."
    }

    @objc private func submit() {
        guard let owner, ready, !finishing, save.isEnabled else { return }
        finishing = true
        save.isEnabled = false
        let text = message.text.trimmingCharacters(in: .whitespacesAndNewlines)
        do {
            try SharedInbox.save(text: text, image: photo, owner: owner)
            extensionContext?.completeRequest(returningItems: [], completionHandler: nil)
        } catch {
            finishing = false
            save.isEnabled = true
            status.text = "Не сохранилось. Проверь место на устройстве и вход в Doompile."
        }
    }

    @objc private func cancel() {
        if !finishing { extensionContext?.cancelRequest(withError: CocoaError(.userCancelled)) }
    }
}
