// Study Finder for iPad: the web app's topic list, with the book page drawn natively so Apple's own
// PencilKit tools work on it. The page sits behind the see-through web view, in the space of its right pane.
import UIKit
import WebKit
import PencilKit
import PDFKit

// ---------- files: the reader's own in Documents (shown in the Files app), the ones that came with the app in pack/ ----------
enum Store {
    static let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
    static let pack = Bundle.main.bundleURL.appendingPathComponent("pack")

    static func own(_ path: String) throws -> URL {
        let parts = path.split(separator: "/", omittingEmptySubsequences: false)
        guard !parts.isEmpty, !parts.contains(where: { $0.isEmpty || $0.hasPrefix(".") }) else { throw Fault("That file name cannot be used.") }
        return parts.reduce(docs) { $0.appendingPathComponent(String($1)) }
    }
    static func find(_ path: String) -> URL? {
        guard let mine = try? own(path) else { return nil }
        if FileManager.default.fileExists(atPath: mine.path) { return mine }
        let given = path.split(separator: "/").reduce(pack) { $0.appendingPathComponent(String($1)) }
        return FileManager.default.fileExists(atPath: given.path) ? given : nil
    }
    static func write(_ data: Data, to path: String) throws {
        let url = try own(path)
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try data.write(to: url, options: .atomic)
    }
    static func names(_ folder: String, _ ending: String) -> [String] {
        let all = [docs, pack].flatMap { (try? FileManager.default.contentsOfDirectory(atPath: $0.appendingPathComponent(folder).path)) ?? [] }
        return Set(all.filter { $0.hasSuffix(ending) && !$0.hasPrefix(".") }.map { String($0.dropLast(ending.count)) }).sorted()
    }
}
struct Fault: LocalizedError { let errorDescription: String?; init(_ text: String) { errorDescription = text } }

// ---------- handwriting: one drawing per book ----------
/// Where each page sits on the long sheet. It depends only on the book, so writing always lands where it was made.
struct Sheet {
    static let width: CGFloat = 800, gap: CGFloat = 10
    var pages: [CGRect] = [], scales: [CGFloat] = [], height: CGFloat = 0
    init(_ doc: PDFDocument) {
        for n in 0..<doc.pageCount {
            let page = doc.page(at: n)!, b = page.bounds(for: .cropBox), size = page.rotation % 180 == 0 ? b.size : CGSize(width: b.height, height: b.width)
            let k = Sheet.width / max(size.width, 1)
            pages.append(CGRect(x: 0, y: height, width: Sheet.width, height: size.height * k)); scales.append(k)
            height += size.height * k + Sheet.gap
        }
    }
    func page(at y: CGFloat) -> Int { max(0, (pages.firstIndex { $0.minY > y } ?? pages.count) - 1) }
}

enum Ink {
    static func path(_ file: String) -> String { "ink/\(file).drawing" }
    static func load(_ file: String) throws -> PKDrawing {
        guard let url = Store.find(path(file)) else { return PKDrawing() }
        let data = try Data(contentsOf: url)
        if let drawing = try? PKDrawing(data: data) { return drawing }
        // never write over a file that could not be read
        try FileManager.default.moveItem(at: url, to: url.appendingPathExtension("damaged-\(Int(Date().timeIntervalSince1970))"))
        throw Fault("The writing in this book could not be read. The file was kept in the Files app, in Study Finder, ink.")
    }
    static func save(_ drawing: PKDrawing, _ file: String) throws {
        if drawing.strokes.isEmpty { if let url = Store.find(path(file)) { try FileManager.default.removeItem(at: url) }; return }
        try Store.write(drawing.dataRepresentation(), to: path(file))
    }
    /// Adds the strokes that are not there yet, so loading a backup twice changes nothing.
    static func merge(_ old: PKDrawing, _ new: PKDrawing) -> PKDrawing {
        func key(_ s: PKStroke) -> String { "\(s.ink.inkType.rawValue) \(s.path.count) \(Int((s.renderBounds.midX / 2).rounded())) \(Int((s.renderBounds.midY / 2).rounded()))" }
        let have = Set(old.strokes.map(key))
        return PKDrawing(strokes: old.strokes + new.strokes.filter { !have.contains(key($0)) })
    }
    /// Strokes from the Safari version: {t, c, w, p: [x, y, pressure, ...]} in page units.
    static func convert(_ list: [[String: Any]], page n: Int, _ sheet: Sheet) -> [PKStroke] {
        guard sheet.pages.indices.contains(n) else { return [] }
        let k = sheet.scales[n], top = sheet.pages[n].minY
        return list.compactMap { s in
            guard let p = s["p"] as? [Double], let c = s["c"] as? String, let w = s["w"] as? Double, let rgb = Int(c.dropFirst(), radix: 16), p.count >= 3 else { return nil }
            let marker = s["t"] as? String == "hi"
            let colour = UIColor(red: CGFloat(rgb >> 16) / 255, green: CGFloat(rgb >> 8 & 255) / 255, blue: CGFloat(rgb & 255) / 255, alpha: 1)
            var points = stride(from: 0, to: p.count - 2, by: 3).map { i -> PKStrokePoint in
                let wide = CGFloat(marker ? w : w * 2 * (0.35 + 0.65 * p[i + 2])) * k
                return PKStrokePoint(location: CGPoint(x: p[i] * k, y: top + p[i + 1] * k), timeOffset: Double(i) / 300, size: CGSize(width: wide, height: wide), opacity: 1, force: 1, azimuth: 0, altitude: .pi / 2)
            }
            if points.count == 1 { points.append(points[0]) }
            return PKStroke(ink: PKInk(marker ? .marker : s["o"] != nil ? .pencil : .pen, color: colour), path: PKStrokePath(controlPoints: points, creationDate: Date(timeIntervalSince1970: 0)))
        }
    }
}

// ---------- the page viewer ----------
final class PageView: UIImageView { var px = 0, asked = 0 }

final class NotesView: UIView, PKCanvasViewDelegate {
    let canvas = PKCanvasView(), paper = UIView(), picker = PKToolPicker()
    let list = NotesView.button("sidebar.left", "Show topics"), back = NotesView.button("arrow.uturn.backward", "Undo"), forth = NotesView.button("arrow.uturn.forward", "Redo")
    private(set) var file = ""
    private var sheet: Sheet?, shown: [Int: PageView] = [:], mark: (page: Int, box: CGRect)?, place: (y: CGFloat, width: CGFloat) = (0, 0), page = -1
    private var pdf: PDFDocument?  // used only on `drawer`
    private let drawer = DispatchQueue(label: "pages", qos: .userInitiated), saver = DispatchQueue(label: "ink")
    private var due: DispatchWorkItem?
    var turned: (Int) -> Void = { _ in }, failed: (String) -> Void = { _ in }
    var active = false { didSet { if active { focus() } else { canvas.resignFirstResponder() } } }

    static func button(_ icon: String, _ label: String) -> UIButton {
        var look = UIButton.Configuration.filled()
        look.image = UIImage(systemName: icon); look.cornerStyle = .capsule
        look.baseBackgroundColor = UIColor(red: 0.086, green: 0.129, blue: 0.247, alpha: 0.92); look.baseForegroundColor = .white
        let b = UIButton(configuration: look); b.accessibilityLabel = label
        return b
    }

    override init(frame: CGRect) {
        super.init(frame: frame)
        clipsToBounds = true; isHidden = true
        overrideUserInterfaceStyle = .light  // in dark mode PencilKit would turn black ink white
        paper.layer.anchorPoint = .zero; paper.isUserInteractionEnabled = false
        canvas.backgroundColor = .clear; canvas.isOpaque = false; canvas.delegate = self
        canvas.drawingPolicy = .pencilOnly  // a finger scrolls and zooms
        canvas.contentInsetAdjustmentBehavior = .never; canvas.contentInset.bottom = 120  // the last lines can clear the palette
        canvas.alwaysBounceVertical = true
        [paper, canvas, list, back, forth].forEach(addSubview)
        picker.colorUserInterfaceStyle = .light; picker.stateAutosaveName = "notes"
        picker.setVisible(true, forFirstResponder: canvas); picker.addObserver(canvas)
        back.addAction(UIAction { [weak self] _ in self?.canvas.undoManager?.undo() }, for: .touchUpInside)
        forth.addAction(UIAction { [weak self] _ in self?.canvas.undoManager?.redo() }, for: .touchUpInside)
    }
    required init?(coder: NSCoder) { fatalError() }

    func focus() { if active, !isHidden, window != nil, !canvas.isFirstResponder { canvas.becomeFirstResponder() } }
    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        let hit = super.hitTest(point, with: event)
        if hit != nil, event?.type == .touches { DispatchQueue.main.async { self.focus() } }  // the palette comes back after typing in the search box
        return hit
    }

    func open(_ name: String, page n: Int) throws {
        if name != file {
            guard let url = Store.find("books/\(name)"), let doc = PDFDocument(url: url), doc.pageCount > 0 else { throw Fault("This book is missing on the iPad. Add it again.") }
            let drawing = try Ink.load(name)
            close()
            file = name; sheet = Sheet(doc)
            drawer.async { self.pdf = PDFDocument(url: url) }
            canvas.drawing = drawing; canvas.undoManager?.removeAllActions()
        }
        clear(); mark = nil; page = -1; isHidden = false
        fit(first: true); go(to: n, y: 0)
        focus()
    }
    func close() {
        flush(); isHidden = true; _ = canvas.resignFirstResponder()
        clear(); file = ""; sheet = nil; drawer.async { self.pdf = nil }
        canvas.drawing = PKDrawing()
    }
    /// Marks the topic's line and brings it near the top. The box is in page units from the page's top left.
    func show(_ box: CGRect, on n: Int) {
        guard let sheet, sheet.pages.indices.contains(n - 1) else { return }
        mark = (n - 1, box.insetBy(dx: -3, dy: 0)); shown[n - 1]?.px = 0
        go(to: n, y: max(0, box.minY - 60) * sheet.scales[n - 1]); refresh()
    }
    private func go(to n: Int, y: CGFloat) {
        guard let sheet, sheet.pages.indices.contains(n - 1) else { return }
        let z = canvas.zoomScale, most = max(0, sheet.height * z + canvas.contentInset.bottom - canvas.bounds.height)
        canvas.setContentOffset(CGPoint(x: 0, y: min(most, (sheet.pages[n - 1].minY + y) * z)), animated: false); sync()
    }

    // ---------- layout: the sheet is always 800 wide, and zoom fits it to the screen ----------
    override func layoutSubviews() {
        super.layoutSubviews()
        let old = canvas.frame.size
        canvas.frame = bounds
        list.frame = CGRect(x: 14, y: 14, width: 50, height: 44)
        forth.frame = CGRect(x: bounds.width - 64, y: 14, width: 50, height: 44); back.frame = CGRect(x: bounds.width - 122, y: 14, width: 50, height: 44)
        if old != bounds.size { fit(first: false) }
    }
    private func fit(first: Bool) {
        guard let sheet, bounds.width > 50 else { return }
        let z = bounds.width / Sheet.width, kept = place, times = first || place.width == 0 ? 1 : canvas.zoomScale / (place.width / Sheet.width)
        canvas.minimumZoomScale = z; canvas.maximumZoomScale = z * 4
        canvas.zoomScale = min(z * 4, max(z, z * times))
        canvas.contentSize = CGSize(width: Sheet.width * canvas.zoomScale, height: sheet.height * canvas.zoomScale)
        place.width = bounds.width
        if !first { canvas.contentOffset = CGPoint(x: canvas.contentOffset.x, y: max(0, kept.y * canvas.zoomScale - bounds.height / 3)) }
        sync(); refresh()
    }
    func scrollViewDidScroll(_ s: UIScrollView) { sync() }
    func scrollViewDidZoom(_ s: UIScrollView) { sync() }
    func scrollViewDidEndZooming(_ s: UIScrollView, with view: UIView?, atScale scale: CGFloat) { refresh() }

    private func sync() {
        guard let sheet, canvas.zoomScale > 0 else { return }
        let z = canvas.zoomScale, off = canvas.contentOffset
        CATransaction.begin(); CATransaction.setDisableActions(true)
        paper.transform = CGAffineTransform(scaleX: z, y: z); paper.layer.position = CGPoint(x: -off.x, y: -off.y)
        CATransaction.commit()
        if bounds.width == place.width { place.y = (off.y + bounds.height / 3) / z }
        let n = sheet.page(at: (off.y + bounds.height / 3) / z)
        if n != page { page = n; turned(n + 1) }
        // pages on the screen, and half a screen around it
        let from = (off.y - bounds.height / 2) / z, to = (off.y + bounds.height * 1.5) / z, near = sheet.pages.indices.filter { sheet.pages[$0].maxY > from && sheet.pages[$0].minY < to }
        for (i, v) in shown where !near.contains(i) { v.removeFromSuperview(); shown[i] = nil }
        for i in near where shown[i] == nil {
            let v = PageView(frame: sheet.pages[i]); v.backgroundColor = .white; paper.addSubview(v); shown[i] = v; draw(i, v)
        }
    }
    private func clear() { shown.values.forEach { $0.removeFromSuperview() }; shown = [:] }
    private func refresh() { for (i, v) in shown { draw(i, v) } }

    private func draw(_ i: Int, _ v: PageView) {
        guard let sheet else { return }
        let size = sheet.pages[i].size, screen = window?.screen.scale ?? 2
        // shortcut: 16 million pixels a page keeps memory safe, raise it if text looks soft when zoomed in
        let px = Int(min(size.width * canvas.zoomScale * screen, sqrt(16e6 * size.width / size.height)).rounded())
        guard px > 0, v.px != px, v.asked != px || v.px == 0 else { return }
        v.asked = px; let mark = self.mark?.page == i ? self.mark?.box : nil, unit = CGFloat(px) / size.width * sheet.scales[i], name = file
        drawer.async { [weak self, weak v] in
            guard let self, v != nil, let page = self.pdf?.page(at: i) else { return }
            let look = UIGraphicsImageRendererFormat(); look.scale = 1; look.opaque = true
            let area = CGSize(width: CGFloat(px), height: (CGFloat(px) * size.height / size.width).rounded())
            let image = UIGraphicsImageRenderer(size: area, format: look).image { c in
                UIColor.white.setFill(); c.fill(CGRect(origin: .zero, size: area))
                let g = c.cgContext
                g.saveGState(); g.translateBy(x: 0, y: area.height); g.scaleBy(x: unit, y: -unit); page.draw(with: .cropBox, to: g); g.restoreGState()
                if let mark {
                    g.setBlendMode(.multiply); UIColor(red: 1, green: 0.85, blue: 0, alpha: 1).setFill()
                    UIBezierPath(roundedRect: mark.applying(CGAffineTransform(scaleX: unit, y: unit)), cornerRadius: 5 * unit).fill()
                }
            }
            DispatchQueue.main.async { if let v, v.asked == px, self.file == name { v.image = image; v.px = px } }
        }
    }

    // ---------- saving ----------
    func canvasViewDrawingDidChange(_ c: PKCanvasView) {
        guard !file.isEmpty else { return }
        back.isEnabled = c.undoManager?.canUndo ?? false; forth.isEnabled = c.undoManager?.canRedo ?? false
        due?.cancel()
        let work = DispatchWorkItem { [weak self] in self?.save(wait: false) }
        due = work; DispatchQueue.main.asyncAfter(deadline: .now() + 0.25, execute: work)
    }
    private func save(wait: Bool) {
        due = nil
        let drawing = canvas.drawing, name = file
        let job = { do { try Ink.save(drawing, name) } catch { DispatchQueue.main.async { self.failed("Your writing was not saved. " + error.localizedDescription) } } }
        wait ? saver.sync(execute: job) : saver.async(execute: job)
    }
    /// Finishes any save still waiting. Called before a book or the app closes.
    func flush() { if let due, !file.isEmpty { due.cancel(); save(wait: true) } else { saver.sync {} } }
    func add(_ new: PKDrawing, to name: String) throws {
        flush()
        let all = Ink.merge(name == file ? canvas.drawing : try Ink.load(name), new)
        try Ink.save(all, name)
        if name == file { canvas.drawing = all; canvas.undoManager?.removeAllActions() }
    }
}

// ---------- the app's own pages and the books, served to the web view ----------
final class Files: NSObject, WKURLSchemeHandler {
    let kinds = ["html": "text/html", "mjs": "text/javascript", "js": "text/javascript", "css": "text/css", "json": "application/json", "wasm": "application/wasm", "png": "image/png", "pdf": "application/pdf", "webmanifest": "application/manifest+json"]
    func webView(_ w: WKWebView, start task: WKURLSchemeTask) {
        let url = task.request.url!, path = String(url.path.drop { $0 == "/" })
        let www = Bundle.main.bundleURL.appendingPathComponent("www")
        let from = path.hasPrefix("data/") ? Store.find(String(path.dropFirst(5))) : path.contains("..") ? nil : www.appendingPathComponent(path.isEmpty ? "index.html" : path)
        let data = from.flatMap { try? Data(contentsOf: $0, options: .mappedIfSafe) }
        let head = ["Content-Type": kinds[from?.pathExtension ?? ""] ?? "application/octet-stream", "Content-Length": "\(data?.count ?? 0)", "Cache-Control": "no-store"]
        task.didReceive(HTTPURLResponse(url: url, statusCode: data == nil ? 404 : 200, httpVersion: "HTTP/1.1", headerFields: head)!)
        task.didReceive(data ?? Data()); task.didFinish()
    }
    func webView(_ w: WKWebView, stop task: WKURLSchemeTask) {}
}

/// Touches in the page area go to the page, unless a question is open on top of it.
final class Stage: UIView {
    let notes = NotesView(); var web: WKWebView!, asking = false
    override func hitTest(_ p: CGPoint, with e: UIEvent?) -> UIView? {
        if !notes.isHidden, !asking, notes.frame.contains(p) { return notes.hitTest(convert(p, to: notes), with: e) }
        return super.hitTest(p, with: e)
    }
}

final class Main: UIViewController, WKScriptMessageHandlerWithReply, WKNavigationDelegate, UIDocumentPickerDelegate {
    let stage = Stage()
    var notes: NotesView { stage.notes }
    var web: WKWebView { stage.web }
    private var exported: ((Any?, String?) -> Void)?
    override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }

    override func loadView() {
        let set = WKWebViewConfiguration()
        set.setURLSchemeHandler(Files(), forURLScheme: "app")
        set.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "app")
        let web = WKWebView(frame: .zero, configuration: set)
        web.isOpaque = false; web.backgroundColor = .clear; web.underPageBackgroundColor = .clear
        web.scrollView.backgroundColor = .clear; web.scrollView.bounces = false; web.scrollView.contentInsetAdjustmentBehavior = .never
        web.navigationDelegate = self
        #if TEST
        web.isInspectable = true
        #endif
        stage.web = web; stage.backgroundColor = UIColor(red: 0.086, green: 0.129, blue: 0.247, alpha: 1)
        web.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        stage.addSubview(notes); stage.addSubview(web); view = stage
        notes.turned = { [weak self] n in self?.js("window.sfPage?.(n)", ["n": n]) }
        notes.failed = { [weak self] t in self?.js("window.sfFail?.(t)", ["t": t]) }
        notes.list.addAction(UIAction { [weak self] _ in self?.js("window.sfList?.()") }, for: .touchUpInside)
    }
    override func viewDidLoad() {
        super.viewDidLoad()
        web.load(URLRequest(url: URL(string: "app://study/")!))
        for name in [UIApplication.willResignActiveNotification, UIApplication.didEnterBackgroundNotification, UIApplication.willTerminateNotification] {
            NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in self?.notes.flush() }
        }
    }
    func js(_ code: String, _ with: [String: Any] = [:]) { web.callAsyncJavaScript(code, arguments: with, in: nil, in: .page) { _ in } }
    // the web part can be shut down by iPadOS when memory is short; start it again
    func webViewWebContentProcessDidTerminate(_ w: WKWebView) { notes.close(); w.load(URLRequest(url: URL(string: "app://study/")!)) }
    func webView(_ w: WKWebView, decidePolicyFor a: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        decisionHandler(["app", "about", "blob"].contains(a.request.url?.scheme ?? "") ? .allow : .cancel)  // nothing on the internet is ever opened
    }

    func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage, replyHandler reply: @escaping (Any?, String?) -> Void) {
        guard let d = m.body as? [String: Any], let op = d["op"] as? String else { return reply(nil, "Not understood") }
        let file = d["file"] as? String ?? "", num = { (k: String) in CGFloat((d[k] as? NSNumber)?.doubleValue ?? 0) }
        do {
            switch op {
            case "list": reply(["books": Store.names("books", ".pdf.json").map { $0 + ".pdf" }, "topics": Store.find("topics.json") != nil], nil); return
            case "write":
                guard let path = d["path"] as? String else { throw Fault("No file name.") }
                if let text = d["text"] as? String { try Store.write(Data(text.utf8), to: path) } else { try part(path, d) }
            case "layout":
                let modal = d["modal"] as? Bool ?? false, typing = d["typing"] as? Bool ?? false
                stage.asking = modal; notes.list.isHidden = !(d["list"] as? Bool ?? false)
                notes.frame = CGRect(x: num("x"), y: num("y"), width: num("w"), height: num("h")); notes.layoutIfNeeded()
                notes.active = !modal && !typing
            case "open": try notes.open(file, page: Int(num("page")))
            case "mark": notes.show(CGRect(x: num("x0"), y: num("y0"), width: num("x1") - num("x0"), height: num("y1") - num("y0")), on: Int(num("page")))
            case "close": notes.close()
            case "ink":
                notes.flush()
                var all: [String: String] = [:]
                for name in Store.names("ink", ".drawing") { all[name] = try Data(contentsOf: Store.own(Ink.path(name))).base64EncodedString() }
                reply(all, nil); return
            case "merge":
                guard let text = d["data"] as? String, let data = Data(base64Encoded: text), let drawing = try? PKDrawing(data: data) else { throw Fault("This backup file is damaged.") }
                try notes.add(drawing, to: file)
            case "old":
                guard let url = Store.find("books/\(file)"), let doc = PDFDocument(url: url) else { throw Fault("Add the book “\(file)” first, then load this backup again.") }
                let sheet = Sheet(doc), pages = d["pages"] as? [[Any]] ?? []
                try notes.add(PKDrawing(strokes: pages.flatMap { p in Ink.convert(p.last as? [[String: Any]] ?? [], page: (p.first as? NSNumber)?.intValue ?? -1, sheet) }), to: file)
            case "export":
                let url = FileManager.default.temporaryDirectory.appendingPathComponent(d["name"] as? String ?? "backup.json")
                try Data((d["text"] as? String ?? "").utf8).write(to: url, options: .atomic)
                exported?(false, nil); exported = reply
                let sheet = UIDocumentPickerViewController(forExporting: [url], asCopy: true); sheet.delegate = self
                present(sheet, animated: true); return
            #if TEST
            case "log": print("LOG", d["text"] ?? ""); fflush(stdout)
            #endif
            default: throw Fault("Not understood: \(op)")
            }
            reply(true, nil)
        } catch { reply(nil, error.localizedDescription) }
    }
    /// A big file arrives in pieces, and gets its name only once it is complete.
    private func part(_ path: String, _ d: [String: Any]) throws {
        let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("part"), to = try Store.own(path)
        guard let text = d["b64"] as? String, let data = Data(base64Encoded: text) else { throw Fault("The file could not be copied.") }
        if d["first"] as? Bool == true { try Data().write(to: tmp) }
        let h = try FileHandle(forWritingTo: tmp); try h.seekToEnd(); try h.write(contentsOf: data); try h.close()
        guard d["last"] as? Bool == true else { return }
        try FileManager.default.createDirectory(at: to.deletingLastPathComponent(), withIntermediateDirectories: true)
        if FileManager.default.fileExists(atPath: to.path) { try FileManager.default.removeItem(at: to) }
        try FileManager.default.moveItem(at: tmp, to: to)
    }
    func documentPicker(_ c: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) { exported?(true, nil); exported = nil }
    func documentPickerWasCancelled(_ c: UIDocumentPickerViewController) { exported?(false, nil); exported = nil }

    #if TEST
    override func viewDidAppear(_ animated: Bool) { super.viewDidAppear(animated); Task { await Check.run(self) } }
    #endif
}

@main final class App: UIResponder, UIApplicationDelegate {
    var window: UIWindow?
    func application(_ a: UIApplication, didFinishLaunchingWithOptions o: [UIApplication.LaunchOptionsKey: Any]?) -> Bool { true }
    func application(_ a: UIApplication, configurationForConnecting s: UISceneSession, options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let c = UISceneConfiguration(name: nil, sessionRole: s.role); c.delegateClass = Scene.self; return c
    }
}
final class Scene: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    func scene(_ s: UIScene, willConnectTo x: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let s = s as? UIWindowScene else { return }
        let w = UIWindow(windowScene: s); w.rootViewController = Main(); w.makeKeyAndVisible(); window = w
    }
}
