import AppKit
import SwiftUI

@MainActor final class RelaySession: ObservableObject {
    @Published var url: URL?
    @Published var starting = false
    @Published var shared = false
    @Published var copied = false
    @Published var error = ""
    private var process: Process?
    private var lifetime: Pipe?
    private var attempt: UUID?
    var hosted: URL? {
        let path = localLab.appendingPathComponent("control/relay-url")
        guard let text = try? String(contentsOf:path,encoding:.utf8),
              let url = URL(string:text.trimmingCharacters(in:.whitespacesAndNewlines)),
              url.scheme == "https", url.host?.hasPrefix("cluster-control-relay.") == true,
              url.host?.hasSuffix(".workers.dev") == true, url.user == nil, url.password == nil,
              url.port == nil, url.query == nil, url.fragment == nil, ["","/"].contains(url.path)
        else {return nil}
        return url
    }
    var label: String {
        if starting {return "Connecting…"}
        if url != nil {return shared ? "Sharing · Keep this Mac awake" : "Preview on this Mac"}
        if hosted != nil {return "Private chat"}
        return "Invite links · Optional alerts"
    }
    @Published var pairing=false
    func pair() {
        guard !pairing else {return}
        pairing=true
        let task=Process()
        task.executableURL=FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent("Applications/Cluster Messages.app/Contents/Resources/Messages.command")
        task.arguments=["--pair"]
        task.standardInput=FileHandle.nullDevice
        task.standardOutput=FileHandle.nullDevice
        task.standardError=FileHandle.nullDevice
        task.terminationHandler={ process in
            Task { @MainActor in
                self.pairing=false
                if process.terminationStatus != 0 {
                    self.error="Could not start pairing. Check your connection or use /pair in Messages."
                }
            }
        }
        do { try task.run() }
        catch { pairing=false; self.error="Cluster Messages is unavailable." }
    }
    func open() {
        if let address = url {
            // Temporary web previews never take over the hosted Terminal session.
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(address.absoluteString, forType:.string)
            copied = true
            return
        }
        guard hosted != nil else {return}
        let command = FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent("Applications/Cluster Messages.app/Contents/Resources/Messages.command")
        guard FileManager.default.isExecutableFile(atPath:command.path) else {
            error = "Install the Cluster Messages Terminal helper first."
            return
        }
        let terminal = URL(fileURLWithPath:"/System/Applications/Utilities/Terminal.app")
        NSWorkspace.shared.open([command],withApplicationAt:terminal,configuration:NSWorkspace.OpenConfiguration()) { _, failure in
            if failure != nil {Task { @MainActor in self.error = "Could not open Messages in Terminal." }}
        }
    }
    func stop() {
        attempt = nil
        try? lifetime?.fileHandleForWriting.close()
        lifetime = nil
        if let p = process, p.isRunning {p.terminate()}
        process = nil
        copied = false
        url = nil
        starting = false
    }
    func launch(share: Bool) {
        guard !starting && process == nil else {return}
        guard let script = Bundle.main.resourceURL?.appendingPathComponent("Relay/local.mjs"),
              FileManager.default.fileExists(atPath:script.path) else {
            error = "Relay files are missing. Rebuild Cluster Control."
            return
        }
        let p = Process(), output = Pipe(), input = Pipe(), id = UUID()
        p.executableURL = URL(fileURLWithPath:"/opt/homebrew/bin/node")
        p.arguments = [script.path,"--panel"] + (share ? ["--share"] : [])
        p.environment = ["HOME":NSHomeDirectory(),"PATH":"/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin"]
        p.currentDirectoryURL = script.deletingLastPathComponent()
        p.standardOutput = output
        p.standardInput = input
        p.standardError = FileHandle.nullDevice
        p.terminationHandler = { _ in
            Task { @MainActor [weak self] in
                guard let self, self.attempt == id else {return}
                self.stop()
                self.error = "The relay stopped. Check the connection and start a new room."
            }
        }
        process = p
        lifetime = input
        attempt = id
        starting = true
        shared = share
        error = ""
        do {try p.run()} catch {
            stop()
            self.error = "Could not start the bundled relay with Homebrew Node."
            return
        }
        let pipe = output.fileHandleForReading
        Task {
            let address = await Task.detached {
                String(decoding:pipe.availableData,as:UTF8.self).trimmingCharacters(in:.whitespacesAndNewlines)
            }.value
            guard attempt == id, let target = URL(string:address) else {return}
            let isLocal = target.scheme == "http" && target.host == "127.0.0.1" && target.port != nil
            let isTunnel = target.scheme == "https" && target.host?.hasSuffix(".trycloudflare.com") == true
            guard share ? isTunnel : isLocal else {stop(); error = "Unexpected relay address."; return}
            let session = URLSession(configuration:.ephemeral)
            defer {session.invalidateAndCancel()}
            var request = URLRequest(url:target.appendingPathComponent("api/info"))
            request.timeoutInterval = 4
            for _ in 0..<25 {
                guard attempt == id else {return}
                if let (data,response) = try? await session.data(for:request),
                   (response as? HTTPURLResponse)?.statusCode == 200,
                   response.url == request.url,
                   let info = try? JSONDecoder().decode([String:String].self,from:data),
                   info["pushKey"]?.count == 87 {
                    guard attempt == id else {return}
                    url = target
                    starting = false
                    return
                }
                try? await Task.sleep(nanoseconds:1_000_000_000)
            }
            if attempt == id {stop(); error = "Could not reach the relay. Check your network and try again."}
        }
        Task {
            try? await Task.sleep(nanoseconds:85_000_000_000)
            if attempt == id && starting {stop(); error = "Relay startup timed out. Try again."}
        }
    }
}

struct RelayRow: View {
    @StateObject private var relay = RelaySession()
    @State private var showing = false
    @State private var stopping = false
    var body: some View {
        HStack(spacing:10) {
            Image(systemName:"bubble.left.and.bubble.right").frame(width:20).foregroundStyle(sky)
            Text("Secure messages").fontWeight(.medium)
            Text(relay.label).foregroundStyle(quiet).lineLimit(1)
            Spacer()
            if let address = relay.hosted, relay.url == nil && !relay.starting {
                ShareLink(item:address) {Label("Share app",systemImage:"square.and.arrow.up")}
                    .labelStyle(.iconOnly)
                    .help("Share the app address without a room invite.")
                Button {relay.pair()} label:{
                    Label(relay.pairing ? "Connecting…" : "Pair device",systemImage:"qrcode")
                }.disabled(relay.pairing)
            }
            if relay.url != nil || relay.starting {
                Button(relay.starting ? "Cancel" : "Stop relay") {
                    if relay.starting {relay.stop()} else {stopping = true}
                }
            }
            Button(relay.url == nil ? "Messages" : (relay.copied ? "Copy again" : "Copy address")) {
                if relay.url != nil || relay.hosted != nil {relay.open()} else {showing = true}
            }.disabled(relay.starting).keyboardShortcut("m",modifiers:[.command,.shift])
        }
        .font(.system(size:14)).buttonStyle(.bordered)
        .onReceive(NotificationCenter.default.publisher(for:NSApplication.willTerminateNotification)) {_ in relay.stop()}
        .sheet(isPresented:$showing) {
            VStack(alignment:.leading,spacing:18) {
                HStack {
                    Image(systemName:"bubble.left.and.bubble.right.fill").font(.title).foregroundStyle(mint)
                    Text("Cluster Relay").font(.title2.bold())
                    Spacer()
                    Button("Close") {showing = false}.keyboardShortcut(.cancelAction)
                }
                Text("Choose a temporary relay, then use Copy address for a web preview. Hosted Terminal chat requires a configured relay. Anyone with a private invite can read and send messages.")
                Divider()
                Text("Share from this Mac").font(.headline).foregroundStyle(mint)
                Text("Start sharing creates a temporary public HTTPS address through Cloudflare for the messaging app only. The Linux console, files and controls stay private.")
                Text("Keep this Mac awake and Cluster Control open. Stopping the relay or closing Cluster Control ends every room on this temporary link.").foregroundStyle(quiet)
                Text("To receive private alerts, turn on Alerts in a room. On iPhone, install the app on the Home Screen first.").foregroundStyle(quiet)
                HStack {
                    Button("Preview on Mac") {showing = false; relay.launch(share:false)}.buttonStyle(KeyButton())
                    Spacer()
                    Button {showing = false; relay.launch(share:true)} label:{
                        Label("Start sharing",systemImage:"link")
                    }.buttonStyle(KeyButton(solid:true))
                }
            }.font(.system(size:14)).lineSpacing(2).padding(26).frame(width:505)
                .fixedSize(horizontal:false,vertical:true).preferredColorScheme(.dark)
        }
        .alert("End all relay rooms?",isPresented:$stopping) {
            Button("Cancel",role:.cancel){}
            Button("Stop relay",role:.destructive) {relay.stop()}
        } message:{Text("All messages held by this relay will be cleared. The invite links will stop working.")}
        .alert("Cluster Relay",isPresented:Binding(get:{!relay.error.isEmpty},set:{_ in relay.error = ""})) {
            Button("OK"){relay.error = ""}
        } message:{Text(relay.error)}
    }
}

struct DesktopAppsRow: View {
    @State private var issue = ""
    var body: some View {
        HStack(spacing:10) {
            Image(systemName:"square.grid.2x2").frame(width:20).foregroundStyle(sky)
            Text("Mac apps").fontWeight(.medium)
            Text("Open independently").foregroundStyle(quiet).lineLimit(1)
            Spacer()
            launch("Cove", "water.waves")
            launch("Cerberus Discovery Lab", "flask")
        }.font(.system(size:14)).buttonStyle(.bordered)
        .alert("Mac apps",isPresented:Binding(get:{!issue.isEmpty},set:{_ in issue=""})) {
            Button("OK"){issue=""}
        } message:{Text(issue)}
    }
    func launch(_ name:String,_ icon:String) -> some View {
        Button {
            let app=FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Applications/"+name+".app")
            NSWorkspace.shared.openApplication(at:app,configuration:NSWorkspace.OpenConfiguration()){_,error in
                if error != nil { Task { @MainActor in issue="Couldn’t open "+name+". Check your Applications folder." }}
            }
        } label:{Label(name,systemImage:icon)}
    }
}
