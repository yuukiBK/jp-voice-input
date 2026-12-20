// livehelper: 途中表示のための文字起こし（macOS 26 以降の内蔵音声認識。Mac の中だけで動く）。
// 引数: 用語（カンマ区切り）
// stdin に WAV のパスを1行送ると、stdout に "text <base64>" か "err <理由>" を1行返す。
// 起動時に "ready" か "unavailable <理由>" を返す。
import AVFoundation
import Foundation
import Speech

func emit(_ s: String) { print(s) }

@main struct Live {
    static func main() async {
        setvbuf(stdout, nil, _IOLBF, 0)
        guard SpeechTranscriber.isAvailable,
              let locale = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: "ja-JP")) else {
            emit("unavailable この Mac では内蔵の音声認識が使えません")
            return
        }
        do {
            // 日本語の認識データがなければ macOS に入れてもらう（初回だけ）
            if let req = try await AssetInventory.assetInstallationRequest(supporting: [SpeechTranscriber(locale: locale, preset: .transcription)]) {
                try await req.downloadAndInstall()
            }
        } catch {
            emit("unavailable 認識データを用意できません: \(error.localizedDescription)")
            return
        }
        let vocab = CommandLine.arguments.count > 1
            ? CommandLine.arguments[1].split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) } : []
        emit("ready")
        while let path = readLine() {
            do {
                let text = try await transcribe(path, locale, vocab)
                emit("text " + Data(text.utf8).base64EncodedString())
            } catch {
                emit("err \(error.localizedDescription)")
            }
        }
    }

    static func transcribe(_ path: String, _ locale: Locale, _ vocab: [String]) async throws -> String {
        let file = try AVAudioFile(forReading: URL(fileURLWithPath: path))
        let tr = SpeechTranscriber(locale: locale, preset: .transcription)
        let an = SpeechAnalyzer(modules: [tr], options: .init(priority: .userInitiated, modelRetention: .processLifetime))
        let ctx = AnalysisContext()
        ctx.contextualStrings[.general] = vocab
        try await an.setContext(ctx)
        async let out: String = {
            var s = ""
            for try await r in tr.results { s += String(r.text.characters) }
            return s
        }()
        if let last = try await an.analyzeSequence(from: file) {
            try await an.finalizeAndFinish(through: last)
        } else {
            await an.cancelAndFinishNow()
        }
        return try await out
    }
}
