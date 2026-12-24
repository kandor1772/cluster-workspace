import AppKit
import CoreImage
import UserNotifications
import Security

// Only the native agent can request this item on behalf of the Terminal watcher.
// No room seed, message, or key is placed in process arguments or preferences.
private enum BlackboxKey {
    static func obtain() throws -> Data {
        let query:[String:Any]=[
            kSecClass as String:kSecClassGenericPassword,
            kSecAttrService as String:"local.cove.blackbox.relay",
            kSecAttrAccount as String:"terminal-v1",
            kSecAttrSynchronizable as String:false
        ]
        func read() throws -> Data? {
            var lookup=query
            lookup[kSecReturnData as String]=true
            var result: CFTypeRef?
            let status=SecItemCopyMatching(lookup as CFDictionary,&result)
            if status==errSecItemNotFound {return nil}
            guard status==errSecSuccess, let data=result as? Data, data.count==32 else {
                throw NSError(domain:NSOSStatusErrorDomain,code:Int(status))
            }
            return data
        }
        if let key=try read() {return key}
        let root=FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".local/share/cluster-workspace/terminal")
        // Never silently replace a missing key for a previously sealed vault.
        if let data=try? Data(contentsOf:root.appendingPathComponent("rooms.json")),
           let record=try? JSONSerialization.jsonObject(with:data) as? [String:Any],record["blackbox"] != nil {
            throw NSError(domain:NSOSStatusErrorDomain,code:Int(errSecItemNotFound))
        }
        var key=Data(count:32)
        guard key.withUnsafeMutableBytes({SecRandomCopyBytes(kSecRandomDefault,32,$0.baseAddress!)})==errSecSuccess else {
            throw NSError(domain:NSOSStatusErrorDomain,code:Int(errSecNotAvailable))
        }
        var fields=query
        fields[kSecAttrLabel as String]="Cove Blackbox · Relay"
        fields[kSecValueData as String]=key
        fields[kSecAttrAccessible as String]=kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        let status=SecItemAdd(fields as CFDictionary,nil)
        guard (status==errSecSuccess || status==errSecDuplicateItem),let check=try read() else {
            throw NSError(domain:NSOSStatusErrorDomain,code:Int(status))
        }
        return check
    }
}

// The QR code travels over the private child pipe, never on a command line.
// Long-lived room keys and chat text stay in Node.
final class MessageAgent: NSObject, NSApplicationDelegate, UNUserNotificationCenterDelegate, NSWindowDelegate {
    private let center = UNUserNotificationCenter.current()
    private var suspended=false
    private var watcher = Process()
    private var input = Pipe()
    private var output = Pipe()
    private var buffer = Data()
    private var permitted = false
    private var requesting = false
    private var pendingOpen: String?
    private var pairWindow: NSWindow?
    private var pairID: String?

    private func showPair(_ url: String, _ id: String, permanent: Bool) {
        guard let qr=CIFilter(name:"CIQRCodeGenerator",parameters:[
            "inputMessage":Data(url.utf8),"inputCorrectionLevel":"M"
        ])?.outputImage else { send("cancelPair",id); return }
        let side=Int(qr.extent.width)
        let scale=max(1,300 / side)
        let image=qr.transformed(by:CGAffineTransform(scaleX:CGFloat(scale),y:CGFloat(scale)))
        guard let bitmap=CIContext().createCGImage(image,from:image.extent) else {
            send("cancelPair",id); return
        }
        let window=NSWindow(contentRect:NSRect(x:0,y:0,width:410,height:480),
            styleMask:[.titled,.closable],backing:.buffered,defer:false)
        window.title="Pair device"
        window.isReleasedWhenClosed=false
        window.sharingType = .none
        window.delegate=self
        let box=NSView(frame:NSRect(x:35,y:84,width:340,height:340))
        box.wantsLayer=true
        box.layer?.backgroundColor=NSColor.white.cgColor
        box.layer?.cornerRadius=14
        let size=CGFloat(side*scale)
        let code=NSImageView(frame:NSRect(x:(340-size)/2,y:(340-size)/2,width:size,height:size))
        code.image=NSImage(cgImage:bitmap,size:NSSize(width:size,height:size))
        code.setAccessibilityLabel("One-time device pairing QR code")
        box.addSubview(code)
        window.contentView?.addSubview(box)
        let heading=NSTextField(labelWithString:"Scan with your phone’s camera")
        heading.font = .systemFont(ofSize:20,weight:.semibold)
        heading.alignment = .center
        heading.frame=NSRect(x:10,y:435,width:390,height:30)
        window.contentView?.addSubview(heading)
        let lifetime=permanent ? "No time limit" : "Expires in five minutes"
        let text=NSTextField(wrappingLabelWithString:"Tap Connect on your device. Keep this code private.\nSingle use · \(lifetime)\nClose this window to cancel.")
        text.alignment = .center
        text.textColor = .secondaryLabelColor
        text.frame=NSRect(x:15,y:8,width:380,height:62)
        window.contentView?.addSubview(text)
        pairID=id
        pairWindow=window
        window.center()
        NSApp.activate(ignoringOtherApps:true)
        window.makeKeyAndOrderFront(nil)
    }
    func windowWillClose(_ notification: Notification) {
        guard notification.object as? NSWindow === pairWindow else {return}
        if let id=pairID {send("cancelPair",id)}
        pairWindow=nil
        pairID=nil
    }

    func applicationDidFinishLaunching(_ note: Notification) {
        center.delegate = self
        let dist=DistributedNotificationCenter.default()
        dist.addObserver(self,selector:#selector(pauseVault),name:.init("com.apple.screenIsLocked"),object:nil)
        dist.addObserver(self,selector:#selector(resumeVault),name:.init("com.apple.screenIsUnlocked"),object:nil)
        let workspace=NSWorkspace.shared.notificationCenter
        workspace.addObserver(self,selector:#selector(pauseVault),name:NSWorkspace.sessionDidResignActiveNotification,object:nil)
        workspace.addObserver(self,selector:#selector(resumeVault),name:NSWorkspace.sessionDidBecomeActiveNotification,object:nil)
        startWatcher()
    }
    @objc private func pauseVault(_ note:Notification) {
        suspended=true
        pairID=nil
        pairWindow?.close()
        buffer.removeAll()
        try? input.fileHandleForWriting.close()
        if watcher.isRunning {watcher.terminate()}
    }
    @objc private func resumeVault(_ note:Notification) {
        guard suspended else {return}
        suspended=false
        startWatcher()
    }
    private func startWatcher() {
        guard !suspended else {return}
        guard var key=try? BlackboxKey.obtain() else {
            // A locked Keychain must not trigger a plaintext fallback.
            DispatchQueue.main.asyncAfter(deadline:.now()+20) { [weak self] in
                if let self, !self.watcher.isRunning {self.startWatcher()}
            }
            return
        }
        defer {key.resetBytes(in:0..<key.count)}
        watcher=Process()
        input=Pipe()
        output=Pipe()
        let child=watcher
        let resources = Bundle.main.resourceURL!
        watcher.executableURL = URL(fileURLWithPath:"/opt/homebrew/bin/node")
        watcher.arguments = [resources.appendingPathComponent("terminal/watch.mjs").path]
        watcher.currentDirectoryURL = resources
        watcher.environment = ["HOME":NSHomeDirectory(),"PATH":"/usr/bin:/bin:/opt/homebrew/bin"]
        watcher.standardInput = input
        watcher.standardOutput = output
        watcher.standardError = FileHandle.nullDevice
        watcher.terminationHandler = { [weak self] child in DispatchQueue.main.async {
            if let self, !self.suspended, self.watcher===child {NSApp.terminate(nil)}
        }}
        do { try watcher.run() } catch { NSApp.terminate(nil);return }
        send("unlock",key.base64EncodedString())
        let handle = output.fileHandleForReading
        DispatchQueue.global().async {
            while true {
                let data = handle.availableData
                if data.isEmpty {return}
                DispatchQueue.main.async { if !self.suspended && self.watcher===child {self.receive(data)} }
            }
        }
        if let id = pendingOpen { send("show",id);pendingOpen=nil }
    }
    func applicationWillTerminate(_ note: Notification) {
        try? input.fileHandleForWriting.close()
        if watcher.isRunning {watcher.terminate()}
    }
    func applicationShouldHandleReopen(_ sender:NSApplication, hasVisibleWindows flag:Bool) -> Bool {
        send("show","")
        return false
    }
    private func send(_ action:String,_ value:String) {
        guard watcher.isRunning else {
            if action == "show" {pendingOpen=value}
            return
        }
        let packet = ["action":action,action == "show" ? "id":"value":value]
        if var data = try? JSONSerialization.data(withJSONObject:packet) {
            data.append(10)
            try? input.fileHandleForWriting.write(contentsOf:data)
        }
    }
    private func receive(_ data:Data) {
        buffer.append(data)
        while let end = buffer.firstIndex(of:10) {
            let line = buffer.prefix(upTo:end)
            buffer.removeSubrange(...end)
            guard let event = try? JSONSerialization.jsonObject(with:line) as? [String:Any],
                  let action = event["action"] as? String else {continue}
            switch action {
            case "pair":
                if let url=event["url"] as? String, let id=event["id"] as? String {showPair(url,id,permanent:event["permanent"] as? Bool == true)}
            case "dismissPair":
                pairID=nil
                pairWindow?.close()
            case "permission","status": permissions(request:action=="permission")
            case "open": openChat()
            case "focus":
                if let app = NSRunningApplication.runningApplications(withBundleIdentifier:"com.apple.Terminal").first {
                    if app.isHidden {app.unhide()}
                    app.activate(options:[.activateAllWindows])
                }
            case "clear": center.removeAllDeliveredNotifications()
            case "incoming","test":
                let content = UNMutableNotificationContent()
                content.title = "Cluster Messages"
                let count = event["count"] as? Int ?? 1
                content.body = action == "test" ? "Test alert. Terminal is ready." :
                    (count == 1 ? "You have a new private message." : "You have \(count) new private messages.")
                content.sound = .default
                if let id = event["id"] as? String {
                    content.userInfo = ["room":id]
                    content.threadIdentifier = id
                }
                if permitted {
                    center.add(UNNotificationRequest(identifier:UUID().uuidString,content:content,trigger:nil)) { error in
                        if error != nil {DispatchQueue.main.async {self.send("status","Banner unavailable")}}
                    }
                } else {permissions(request:false)}
            default: break
            }
        }
    }
    private func permissions(request:Bool) {
        center.getNotificationSettings { settings in
            DispatchQueue.main.async {
                switch settings.authorizationStatus {
                case .notDetermined where request && !self.requesting:
                    self.requesting=true
                    self.center.requestAuthorization(options:[.alert,.sound]) { _, error in
                        DispatchQueue.main.async {
                            self.requesting=false
                            if error != nil {self.send("status","Banner unavailable")}
                            else {self.permissions(request:false)}
                        }
                    }
                    self.send("status","Allow notifications")
                case .authorized,.provisional,.ephemeral:
                    self.permitted=true
                    self.send("status",settings.alertSetting == .enabled ? "On" : "Banners off")
                case .denied:
                    self.permitted=false
                    self.send("status","Blocked by macOS")
                default: self.send("status","Allow notifications")
                }
            }
        }
    }
    private func openChat() {
        let file = Bundle.main.resourceURL!.appendingPathComponent("Messages.command")
        let terminal = URL(fileURLWithPath:"/System/Applications/Utilities/Terminal.app")
        NSWorkspace.shared.open([file],withApplicationAt:terminal,configuration:NSWorkspace.OpenConfiguration()) { _,error in
            if error != nil {DispatchQueue.main.async {self.send("failed","")}}
        }
    }
    func userNotificationCenter(_ center:UNUserNotificationCenter,willPresent notification:UNNotification,
                                withCompletionHandler completion:@escaping (UNNotificationPresentationOptions)->Void) {
        completion([.banner,.list,.sound])
    }
    func userNotificationCenter(_ center:UNUserNotificationCenter,didReceive response:UNNotificationResponse,
                                withCompletionHandler completion:@escaping ()->Void) {
        let id = response.notification.request.content.userInfo["room"] as? String ?? ""
        DispatchQueue.main.async {self.send("show",id);completion()}
    }
}

@main enum MessagesMain {
    static func main() {
        let app=NSApplication.shared
        let agent=MessageAgent()
        app.setActivationPolicy(.accessory)
        app.delegate=agent
        withExtendedLifetime(agent) {app.run()}
    }
}
