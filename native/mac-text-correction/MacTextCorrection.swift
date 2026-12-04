import AppKit

private struct Request: Decodable {
    let text: String
    let wordLength: Int
    let complete: Bool?
}

@MainActor private func correction(for request: Request) -> String? {
    let text = request.text as NSString
    guard text.length <= 160, text.hasSuffix(" "),
          (2...40).contains(request.wordLength), text.length > request.wordLength else {
        return nil
    }
    let word = NSRange(location: text.length - 1 - request.wordLength, length: request.wordLength)
    let checker = NSSpellChecker.shared
    let language = checker.automaticallyIdentifiesLanguages
        ? checker.language(forWordRange: word, in: request.text, orthography: nil) ?? checker.language()
        : checker.language()
    if request.complete == true {
        if #available(macOS 14, *), !NSSpellChecker.isAutomaticInlinePredictionEnabled { return nil }
        let prefix = text.substring(with: word)
        return checker.completions(forPartialWordRange: word, in: text.substring(to: text.length - 1), language: language, inSpellDocumentWithTag: 0)?.first { $0.hasPrefix(prefix) && $0 != prefix }
    }
    guard NSSpellChecker.isAutomaticSpellingCorrectionEnabled else { return nil }
    return checker.correction(forWordRange: word, in: request.text, language: language, inSpellDocumentWithTag: 0)
}

@main struct MacTextCorrection {
    static func main() {
        // Keep AppKit on the main run loop, including system preference notifications.
        DispatchQueue.global().async {
            let decoder = JSONDecoder()
            let encoder = JSONEncoder()
            while let line = readLine() {
                let request = line.utf8.count <= 1024
                    ? try? decoder.decode(Request.self, from: Data(line.utf8))
                    : nil
                let result = DispatchQueue.main.sync { request.flatMap { correction(for: $0) } }
                let response = (try? encoder.encode(result)) ?? Data("null".utf8)
                FileHandle.standardOutput.write(response + Data([10]))
            }
            exit(0)
        }
        RunLoop.main.add(Port(), forMode: .default)
        RunLoop.main.run()
    }
}
