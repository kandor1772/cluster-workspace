import SwiftUI
import AppKit
import WebKit
import UniformTypeIdentifiers

enum ClusterCommand: Equatable {
    case terminal(String), app(String), output([String]), lean(String?), help, invalid

    static func parse(_ line: String) -> Self {
        guard line.utf8.count <= 4096, !line.contains(where: { $0.isNewline }) else { return .invalid }
        var words = line.split(whereSeparator: { $0.isWhitespace }).map(String.init)
        guard !words.isEmpty else { return .invalid }
        var first = words.removeFirst().lowercased()
        if first.hasPrefix("/") { first.removeFirst() }
        if first == "help" || first == "?" { return .help }
        let lower = words.map { $0.lowercased() }
        let spellings = ["ceberus", "cerberus"]
        if first == "lean" || (first == "cove" && lower.first == "lean") {
            switch first == "lean" ? lower : Array(lower.dropFirst()) {
            case [], ["check"]: return .lean(nil)
            case ["example"]: return .lean("--example")
            case ["--version"]: return .lean("--version")
            default: return .invalid
            }
        }
        if first == "cove" {
            switch lower {
            case []: return .terminal("Cove")
            case ["offline"]: return .terminal("Cove Offline")
            case ["app"], ["gui"]: return .app("Cove")
            case ["--version"], ["--help"], ["help"], ["-h"]: return .output(lower)
            default:
                guard let sub = lower.first, spellings.contains(sub) else { return .invalid }
                words.removeFirst()
            }
        } else if !spellings.contains(first) { return .invalid }
        if words.count == 1, ["open","app"].contains(words[0].lowercased()) {
            return .app("Cerberus Discovery Lab")
        }
        // The first argument always selects Cove's local lab, never a Codex subcommand.
        return .output(["ceberus"] + words)
    }

    static let guide = """
    cove                     Start an interactive coding session
    cove offline             Chat on this Mac
    cove app                 Open the standalone app

    ceberus                  Show the guide and a worked example
    ceberus discover         Search for a recurrence
    ceberus open             Open Cerberus Discovery Lab

    ceberus run n=60 moves=6,10 goals=0
    ceberus test n=90 moves=1,3 period=2 delta=1

    lean                     Check a trusted .lean file on this Mac
    lean example             Prove the 60-state result in Lean
    lean --version           Show the local compiler version

    Both ceberus and cerberus work. Press ⌘K to focus the field.
    Cove starts in the Mac checkout of this project. Enter your
    coding task in Terminal after the session opens.
    """

    static func runLocal(_ args: [String], lean: Bool = false) -> String {
        let p = Process(), pipe = Pipe()
        let tool = lean ? "Lean" : "Cove"
        p.executableURL = FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent(lean ? ".local/bin/cluster-lean" :
                "Applications/Cove.app/Contents/Resources/Terminal/cove")
        p.arguments = args
        p.standardInput = FileHandle.nullDevice
        p.standardOutput = pipe
        p.standardError = pipe
        do {
            try p.run()
            let reader = pipe.fileHandleForReading
            var data = Data()
            let limit = lean ? 512 * 1024 : Int.max
            var truncated = false
            while true {
                let chunk = reader.availableData
                if chunk.isEmpty { break }
                let remaining = limit - data.count
                if chunk.count > remaining { truncated = true }
                data.append(chunk.prefix(remaining))
            }
            p.waitUntilExit()
            var text = String(decoding:data, as:UTF8.self)
            if truncated { text += "\nOutput truncated. Run in Terminal for the full report." }
            if text.isEmpty || (lean && p.terminationStatus != 0) {
                text = "\(tool) exited with status \(p.terminationStatus).\n" + text
            }
            return text
        } catch { return "Could not run \(tool). " + error.localizedDescription }
    }
}

struct CommandBar: View {
    @ObservedObject var panel: PanelState
    @State private var line = ""
    @State private var running = false
    @State private var result = ""
    @State private var title = ""
    @State private var typeset = false
    @State private var source = false
    @FocusState private var focused: Bool

    var body: some View {
        HStack(spacing:10) {
            Button { focused = true } label: {
                Label("Command", systemImage:"chevron.right.square").fontWeight(.medium)
            }.buttonStyle(.plain).keyboardShortcut("k",modifiers:.command)
            TextField("Type cove, ceberus or lean",text:$line)
                .textFieldStyle(.plain).font(.system(size:13,design:.monospaced))
                .padding(.horizontal,12).frame(height:32)
                .background(base,in:RoundedRectangle(cornerRadius:8))
                .overlay(RoundedRectangle(cornerRadius:8).stroke(focused ? mint : quiet.opacity(0.5)))
                .focused($focused).onSubmit(submit).accessibilityLabel("Cluster command")
            Button(action:submit) {
                Label(running ? "Running…" : "Run",systemImage:"return")
            }.buttonStyle(.borderedProminent).tint(mint).foregroundStyle(base)
                .disabled(running || line.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty)
            Button { show("Commands",ClusterCommand.guide) } label: {
                Image(systemName:"questionmark.circle").foregroundStyle(sky)
            }.buttonStyle(.plain).accessibilityLabel("Command help").disabled(running)
        }.font(.system(size:14))
        .sheet(isPresented:Binding(get:{!result.isEmpty},set:{if !$0 {result=""}}),
               onDismiss:{ focused = true }) {
            VStack(alignment:.leading,spacing:16) {
                HStack {
                    Text(title).font(.title3.bold()).lineLimit(1).truncationMode(.tail)
                    Spacer()
                    if typeset {
                        Button(source ? "Formatted" : "Source") {source.toggle()}
                    }
                    Button(typeset ? "Copy Markdown" : "Copy") {
                        NSPasteboard.general.clearContents()
                        NSPasteboard.general.setString(result,forType:.string)
                    }
                    Button("Done"){result=""}.keyboardShortcut(.defaultAction)
                }
                if typeset && !source {
                    LabReport(text:result,source:$source).clipShape(RoundedRectangle(cornerRadius:12))
                } else {
                    ScrollView {
                        Text(verbatim:result).font(.system(size:13,design:.monospaced))
                            .lineSpacing(3).textSelection(.enabled).frame(maxWidth:.infinity,alignment:.leading)
                    }.padding(16).background(base,in:RoundedRectangle(cornerRadius:12))
                }
            }.padding(24).frame(width:690,height:500).preferredColorScheme(.dark)
        }
    }

    func show(_ heading:String,_ text:String, math:Bool = false) {
        typeset = math
        source = false
        title = heading
        result = text
    }

    func submit() {
        guard !running else {return}
        let command = line.trimmingCharacters(in:.whitespacesAndNewlines)
        guard !command.isEmpty else {return}
        switch ClusterCommand.parse(command) {
        case .terminal(let name):
            panel.console(name)
        case .app(let name):
            let url=FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Applications/\(name).app")
            if !NSWorkspace.shared.open(url) {panel.issue="Could not open \(name)."}
        case .lean(let option):
            let argument: String
            if let option {
                argument = option
            } else {
                let picker = NSOpenPanel()
                picker.title = "Check a Lean file"
                picker.message = "Choose a trusted .lean file. Lean can execute code on this Mac. Warnings count as errors."
                picker.prompt = "Check"
                picker.allowedContentTypes = [UTType(filenameExtension:"lean") ?? .plainText]
                guard picker.runModal() == .OK, let url = picker.url, url.pathExtension == "lean" else {return}
                argument = url.path
            }
            running = true
            Task {
                let text = await Task.detached(priority:.userInitiated) {
                    ClusterCommand.runLocal([argument], lean:true)
                }.value
                running = false
                show(command,text)
            }
        case .output(let args):
            running = true
            let math = args.first == "ceberus" && !args.contains("--json") && !args.contains("--markdown")
            let launchArgs = math ? args + ["--markdown"] : args
            Task {
                let text = await Task.detached(priority:.userInitiated) { ClusterCommand.runLocal(launchArgs) }.value
                running = false
                show(command,text,math:math)
            }
        case .help: show("Commands",ClusterCommand.guide)
        case .invalid: show("Unknown command",ClusterCommand.guide)
        }
    }
}

// Use the same offline KaTeX and Markdown files as Cove. Data is passed as a string argument.
private struct LabReport: NSViewRepresentable {
    let text: String
    @Binding var source: Bool
    private static let page = FileManager.default.homeDirectoryForCurrentUser
        .appendingPathComponent("Applications/Cove.app/Contents/Resources/Math/index.html")

    @MainActor final class Coordinator: NSObject, WKNavigationDelegate {
        let host: LabReport
        init(_ host: LabReport) {self.host = host}
        func webView(_ view: WKWebView, decidePolicyFor action: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            decisionHandler(action.request.url == LabReport.page ? .allow : .cancel)
        }
        func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) {
            let render = """
            const style = document.createElement("style")
            style.textContent = `
                html,body {overflow:auto;background:#0f1520;color:#edf3fa;color-scheme:dark}
                body {padding:18px 22px;font-size:15px}
                strong,th {color:#6eebbf}
                th,td {border-color:#41576a;padding:5px 14px}
                th {background:#19232f}
                code {background:#192d38;color:#b4e5ff}
                .Equation {color:#bfe8ff}
            `
            document.head.appendChild(style)
            window.showMath(report)
            """
            view.callAsyncJavaScript(render, arguments:["report":host.text], in:nil, in:.page) { [weak self] value in
                if case .failure = value {self?.host.source = true}
            }
        }
        func webView(_ view: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {host.source = true}
        func webView(_ view: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {host.source = true}
        func webViewWebContentProcessDidTerminate(_ view: WKWebView) {host.source = true}
    }
    func makeCoordinator() -> Coordinator {Coordinator(self)}
    func makeNSView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        let view = WKWebView(frame:.zero,configuration:config)
        view.underPageBackgroundColor = NSColor(base)
        view.navigationDelegate = context.coordinator
        view.loadFileURL(Self.page,allowingReadAccessTo:Self.page.deletingLastPathComponent())
        return view
    }
    func updateNSView(_ view: WKWebView, context: Context) {}
}
