// Runs inside the app in the simulator (only in -D TEST builds), with made-up books. Prints one line per check.
import UIKit
import WebKit
import PencilKit
import PDFKit

@MainActor enum Check {
    static var bad = 0
    static func say(_ s: String) { print(s); fflush(stdout) }
    static func ok(_ name: String, _ pass: Bool, _ more: Any = "") { if !pass { bad += 1 }; say("\(pass ? "PASS" : "FAIL") \(name) \(more)") }
    static func wait(_ s: Double) async { try? await Task.sleep(nanoseconds: UInt64(s * 1e9)) }
    static func shot(_ name: String) async { await wait(1.2); say("SHOT \(name)"); for _ in 0..<60 { await wait(0.25); if FileManager.default.fileExists(atPath: NSTemporaryDirectory() + name) { break } } }  // check.sh leaves a file once the picture is taken

    static func pdf(_ word: String, _ pages: Int) -> Data {
        UIGraphicsPDFRenderer(bounds: CGRect(x: 0, y: 0, width: 595, height: 842)).pdfData { c in
            for n in 1...pages {
                c.beginPage()
                ("\(word) heading \(n)" as NSString).draw(at: CGPoint(x: 60, y: 90 + n * 9), withAttributes: [.font: UIFont.boldSystemFont(ofSize: 22)])
                for k in 0..<12 { ("Plain line \(k) on page \(n) about \(word.lowercased()) and prices in the market" as NSString).draw(at: CGPoint(x: 60, y: 490 + k * 24), withAttributes: [.font: UIFont.systemFont(ofSize: 13)]) }
            }
        }
    }
    static func stroke(_ x: CGFloat, _ y: CGFloat, _ ink: PKInk.InkType = .pen) -> PKStroke {
        let p = (0..<20).map { PKStrokePoint(location: CGPoint(x: x + CGFloat($0) * 8, y: y + sin(CGFloat($0)) * 10), timeOffset: Double($0) / 60, size: CGSize(width: 5, height: 5), opacity: 1, force: 1, azimuth: 0, altitude: 1.5) }
        return PKStroke(ink: PKInk(ink, color: ink == .marker ? .yellow : .blue), path: PKStrokePath(controlPoints: p, creationDate: Date()))
    }

    static func run(_ app: Main) async {
        let web = app.web, notes = app.notes, a = "MRUNAL test.pdf", b = "KALIA test.pdf"
        @discardableResult func js(_ code: String, _ args: [String: Any] = [:]) async -> Any? {
            do { return try await web.callAsyncJavaScript("const m = await import('/ipad.mjs');" + code, arguments: args, in: nil, contentWorld: .page) }
            catch { let e = error as NSError; return "ERROR " + ((e.userInfo["WKJavaScriptExceptionMessage"] as? String) ?? e.localizedDescription) }
        }
        func text(_ code: String, _ args: [String: Any] = [:]) async -> String { await js(code, args).map { "\($0)" } ?? "nil" }
        func file(_ name: String, _ body: String) async -> String {
            await text("try{const r=await m.api('/api/upload?name=x.json',new File([t],n));return r.note||'added'}catch(e){return 'refused: '+e.message}", ["t": body, "n": name])
        }
        func header() async -> String { await text("return document.getElementById('where').textContent") }
        for _ in 0..<60 { await wait(0.5); if await text("return document.body.classList.contains('native')&&document.readyState") == "complete" { break } }
        await wait(1)

        if UserDefaults.standard.bool(forKey: "again") {  // second start: is everything still there?
            let s = await text("const s=await m.api('/api/state');return s.books.length+' '+s.topics.length")
            ok("books and topic kept after restart", s == "2 1", s)
            await js("await m.open(f,7,'')", ["f": a]); await wait(1)
            ok("writing kept after restart", notes.canvas.drawing.strokes.count == 4, notes.canvas.drawing.strokes.count)
            await shot("restart"); say("DONE \(bad) bad"); exit(0)
        }

        await shot("empty")
        for (name, word, n) in [(a, "Elasticity", 40), (b, "Inflation", 25)] {
            let r = await text("const x=Uint8Array.from(atob(d),c=>c.charCodeAt(0));try{return (await m.api('/api/upload?name='+encodeURIComponent(n),new File([x],n))).file}catch(e){return e.message}", ["d": pdf(word, n).base64EncodedString(), "n": name])
            ok("add book", r == name, r)
        }
        let found = await text("return (await m.api('/api/search?q=Elasticity%20heading%207'))[0]?.page")
        ok("search", found == "7", found)
        let saved = await text("return (await m.api('/api/save',{name:'Elasticity',folder:'Week 1',group:'Economy',book:a,page:7,end:8,find:'Elasticity heading 7',also:{book:b,page:3,end:3,find:'Inflation heading 3'}})).id", ["a": a, "b": b])
        ok("save topic", saved.count == 8, saved)
        web.reload(); await wait(3)
        await js("document.querySelector('.folder').click()"); await wait(1.5)
        await js("[...document.querySelectorAll('.row')].at(-1).click()"); await wait(1)
        let asks = await text("return document.querySelectorAll('dialog[open]').length")
        ok("asks which book", asks == "1", asks); ok("question is on top", app.stage.asking)
        await shot("question")
        await js("const d=document.querySelector('dialog[open]');[...d.querySelectorAll('button')].find(x=>x.textContent.includes('MRUNAL')).click()"); await wait(2.5)
        ok("topic opened", notes.file == a && !notes.isHidden, notes.file)
        let h = await header(); ok("header", h.contains("p. 7"), h)

        // the drawn page fills exactly the space the screen leaves for it
        let r = await js("const r=document.getElementById('pane').getBoundingClientRect();return [r.left,r.top,r.width,r.height]") as? [Double] ?? []
        ok("page in place", r.count == 4 && abs(notes.frame.minX - r[0]) < 1 && abs(notes.frame.minY - r[1]) < 1 && abs(notes.frame.width - r[2]) < 1 && abs(notes.frame.height - r[3]) < 1, notes.frame)
        ok("palette", notes.picker.isVisible && notes.canvas.isFirstResponder, "visible \(notes.picker.isVisible)")
        func over(_ x: CGFloat, _ y: CGFloat) -> Bool { app.stage.hitTest(CGPoint(x: x, y: y), with: nil)?.isDescendant(of: notes) == true }
        ok("Pencil reaches the page", over(notes.frame.midX, notes.frame.midY))
        func pencil(_ v: UIView) -> Int { v.interactions.filter { $0 is UIPencilInteraction }.count + v.subviews.reduce(0) { $0 + pencil($1) } }
        say("INFO pencil interactions: page \(pencil(notes)), all windows \(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows).map { "\(type(of: $0)) \(pencil($0))" }); double-tap setting \(UIPencilInteraction.preferredTapAction.rawValue)")

        // the marked line, compared with where PDFKit itself finds the words
        let doc = PDFDocument(url: Store.find("books/\(a)")!)!, page7 = doc.page(at: 6)!, hit = doc.findString("Elasticity heading 7", withOptions: [])[0].bounds(for: page7)
        let k = notes.canvas.zoomScale * 800 / 595, tall: CGFloat = 842 * 800 / 595 + 10
        let onScreen = 6 * tall * notes.canvas.zoomScale + (842 - hit.maxY) * k - notes.canvas.contentOffset.y
        ok("topic near the top of the screen", onScreen > 0 && onScreen < 130 * k, onScreen)
        await shot("open")
        let picture = UIGraphicsImageRenderer(bounds: notes.bounds).image { c in notes.layer.render(in: c.cgContext) }
        func colour(_ x: CGFloat, _ y: CGFloat) -> [Int] {
            let s = picture.scale
            guard let dot = picture.cgImage?.cropping(to: CGRect(x: (x * s).rounded(), y: (y * s).rounded(), width: 1, height: 1)) else { return [0, 0, 0] }
            var px = [UInt8](repeating: 0, count: 4)
            CGContext(data: &px, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!.draw(dot, in: CGRect(x: 0, y: 0, width: 1, height: 1))
            return px.map(Int.init)
        }
        let on = colour((hit.minX - 1.5) * k, onScreen + hit.height / 2 * k), below = colour(hit.minX * k, onScreen + hit.height * k * 2.2)
        ok("line is marked yellow", on[0] > 200 && on[2] < 90, on); ok("only that line", below[2] > 200, below)

        // writing saves itself
        notes.canvas.drawing.strokes.append(stroke(150, 6 * tall + 400)); notes.canvas.drawing.strokes.append(stroke(150, 6 * tall + 460, .marker))
        await wait(1)
        ok("saved by itself", (try? Ink.load(a))?.strokes.count == 2)
        await shot("written")
        notes.canvas.drawing.strokes.append(stroke(150, 6 * tall + 520)); await js("await m.open(f,3,'Inflation heading 3')", ["f": b])  // leaves before the save is due
        await wait(1)
        ok("other book is clean", notes.file == b && notes.canvas.drawing.strokes.isEmpty)
        ok("last stroke kept when leaving", (try? Ink.load(a))?.strokes.count == 3)
        await js("await m.open(f,7,'Elasticity heading 7')", ["f": a]); await wait(1)
        ok("writing back on return", notes.canvas.drawing.strokes.count == 3)

        // the Safari version's backup
        let old = "SFINK1\n" + ##"{"ink":[["MRUNAL test.pdf",6,[{"t":"pen","c":"#b3261e","w":2,"p":[100,500,0.5,200,500,0.5,300,500,0.5]}]]],"topics":[]}"##
        let said = await file("a", old), n = notes.canvas.drawing.strokes.count
        ok("Safari backup loads", said.hasPrefix("Writing loaded"), said)
        let box = notes.canvas.drawing.strokes.last?.renderBounds ?? .zero, want = CGPoint(x: 200 * 800 / 595.0, y: 6 * tall + 500 * 800 / 595.0)
        ok("Safari stroke in the right place", n == 4 && abs(box.midX - want.x) < 6 && abs(box.midY - want.y) < 6, "\(box) want \(want)")
        _ = await file("a", old); ok("loading it twice adds nothing", notes.canvas.drawing.strokes.count == 4, notes.canvas.drawing.strokes.count)

        // this app's own backup
        let backup = await text("return 'SFINK2\\n'+JSON.stringify({ink:await window.webkit.messageHandlers.app.postMessage({op:'ink'}),topics:(await m.api('/api/state')).topics})")
        _ = await file("b", backup); ok("own backup twice adds nothing", notes.canvas.drawing.strokes.count == 4, notes.canvas.drawing.strokes.count)
        notes.canvas.drawing = PKDrawing(); await wait(1)
        ok("erasing all is saved", (try? Ink.load(a))?.strokes.isEmpty == true)
        _ = await file("b", backup); ok("own backup restores", notes.canvas.drawing.strokes.count == 4)
        for (name, t) in [("cut", String(backup.dropLast(40))), ("altered", backup.replacingOccurrences(of: "\"ink\":{\"MRUNAL test.pdf\":\"", with: "\"ink\":{\"MRUNAL test.pdf\":\"AAAA"))] { let m = await file("c", t); ok("\(name) backup refused", m.contains("damaged"), m) }
        ok("still 4 strokes", notes.canvas.drawing.strokes.count == 4)

        // zoom, full page, turning the iPad
        let z = notes.canvas.minimumZoomScale
        notes.canvas.setZoomScale(z * 2, animated: false); await wait(1)
        ok("page and writing zoom together", abs(notes.paper.transform.a - notes.canvas.zoomScale) < 0.001 && abs(notes.paper.layer.position.y + notes.canvas.contentOffset.y) < 0.5)
        await shot("zoomed"); notes.canvas.setZoomScale(z, animated: false)
        await js("await m.open(f,7,'Elasticity heading 7')", ["f": a]); await wait(1)
        await js("document.getElementById('full').click()"); await wait(1.5)
        ok("full page", notes.frame.width == app.view.bounds.width && !notes.list.isHidden, notes.frame)
        let h2 = await header(); ok("same page after full page", h2.contains("p. 7"), h2)
        await shot("full")
        ok("list button on top", app.stage.hitTest(notes.convert(notes.list.center, to: app.stage), with: nil)?.isDescendant(of: notes.list) == true)
        notes.list.sendActions(for: .touchUpInside); await wait(1.5); ok("list comes back", notes.frame.minX > 100); ok("list stays touchable", !over(60, 300)); ok("list button goes with it", notes.list.isHidden)
        let foot = await js("return document.getElementById('backup').getBoundingClientRect().bottom") as? Double ?? 9999
        ok("palette leaves the list's buttons free", foot < app.view.bounds.height - 90, "\(foot) of \(app.view.bounds.height)")
        for (name, way) in [("portrait", UIInterfaceOrientationMask.portrait), ("landscape", .landscapeRight)] {
            app.view.window!.windowScene!.requestGeometryUpdate(.iOS(interfaceOrientations: way)) { say("INFO turn \($0)") }
            await wait(3); let v = app.view.bounds
            ok(name, (v.width < v.height) == (name == "portrait"), v.size)
            let h3 = await header(); ok("\(name) keeps the page", h3.contains("p. 7"), h3)
            await shot(name)
        }
        // typing hides the palette, and leaving the box brings it back
        await js("document.getElementById('q').focus()"); await wait(1); ok("typing puts the palette away", !notes.canvas.isFirstResponder)
        await js("document.activeElement.blur()"); await wait(1); ok("palette back", notes.canvas.isFirstResponder)
        for _ in 0..<12 { for p in [1, 20, 40] { await js("await m.open(f,p,'')", ["f": a, "p": p]) } }
        ok("many jumps", notes.canvas.drawing.strokes.count == 4 && notes.paper.subviews.count < 8, notes.paper.subviews.count)
        notes.flush(); UserDefaults.standard.set(true, forKey: "again"); UserDefaults.standard.synchronize()
        say("DONE \(bad) bad"); exit(0)
    }
}
