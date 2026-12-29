import Foundation
import PDFKit
import Vision
import AppKit

func recognizeImage(_ cgImage: CGImage) -> String {
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.usesLanguageCorrection = true
    request.recognitionLanguages = ["ko-KR", "en-US"]

    let handler = VNImageRequestHandler(cgImage: cgImage, options: [:])
    do {
        try handler.perform([request])
    } catch {
        return ""
    }

    let observations = request.results ?? []
    let lines = observations.compactMap { $0.topCandidates(1).first?.string }
    return lines.joined(separator: "\n")
}

func renderPDFPageToCGImage(_ page: PDFPage, dpi: CGFloat = 180.0) -> CGImage? {
    let bounds = page.bounds(for: .mediaBox)
    let scale = dpi / 72.0
    let width = max(1, Int(bounds.width * scale))
    let height = max(1, Int(bounds.height * scale))
    let colorSpace = CGColorSpaceCreateDeviceRGB()

    guard let ctx = CGContext(
        data: nil,
        width: width,
        height: height,
        bitsPerComponent: 8,
        bytesPerRow: 0,
        space: colorSpace,
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
    ) else {
        return nil
    }

    ctx.setFillColor(NSColor.white.cgColor)
    ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
    ctx.scaleBy(x: scale, y: scale)
    page.draw(with: .mediaBox, to: ctx)
    return ctx.makeImage()
}

func extractTextFromFile(_ path: String) -> String {
    let url = URL(fileURLWithPath: path)
    let ext = url.pathExtension.lowercased()

    if ext == "pdf" {
        guard let doc = PDFDocument(url: url) else { return "" }
        var pagesText: [String] = []
        for i in 0..<doc.pageCount {
            guard let page = doc.page(at: i) else { continue }
            let embedded = (page.string ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            if !embedded.isEmpty {
                pagesText.append(embedded)
            } else if let cgImage = renderPDFPageToCGImage(page) {
                let ocr = recognizeImage(cgImage).trimmingCharacters(in: .whitespacesAndNewlines)
                if !ocr.isEmpty {
                    pagesText.append(ocr)
                }
            }
        }
        return pagesText.joined(separator: "\n\n")
    }

    guard let image = NSImage(contentsOf: url),
          let cgImage = image.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
        return ""
    }
    return recognizeImage(cgImage)
}

if CommandLine.arguments.count < 2 {
    fputs("Usage: linknote_ocr <file-path>\n", stderr)
    exit(2)
}

let output = extractTextFromFile(CommandLine.arguments[1])
print(output)
