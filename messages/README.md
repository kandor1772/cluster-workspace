# Cluster Relay

## Cove Blackbox

Run **cove blackbox** at the Mac shell, or type **blackbox** in Cove. The command tests the local Relay encryption code with disposable content and reports whether the Messages helper is running. **cove blackbox open** opens Messages. Enter **/blackbox** in a room to see its encryption version. Neither the model nor a cloud AI provider receives messages, room keys, PINs or files through this feature.

New Relay rooms, groups and pairings use Blackbox v2 on updated clients. The client derives separate non-exportable AES-256-GCM keys for messages, file contents and file names using Web Crypto HKDF-SHA-256. The room seed stays on participants’ devices and in direct invitations. Previously created rooms keep their original encryption and file name behavior. There is no server-side rewrite of old history. Refresh Relay and reopen older Terminal windows before joining a v2 room.

**Invite by PIN → Copy approval link** creates a single-use link with no deadline. In Messages use **/invite** and then **/copy** while the PIN is shown. The other person opens the link and chooses Continue, or uses **/join**. Compare both labels independently and approve on the original device only if they match. Use **/cancel** to revoke the pending invitation. The approval link carries a PIN and never carries the room seed. **Copy invite**, **Share** and **/copy** outside PIN mode still give direct access, including retained history. Existing copies of a room secret cannot be revoked by forgetting a room. To change membership, start a new room and invite only the intended members.

On this Mac, the login agent retrieves a local vault key from Keychain and supplies it to the watcher over its private input pipe. The watcher encrypts room and pending PIN records using AES-GCM before writing them, verifies new records before replacing old files, and stops when the screen locks. The local watcher resumes after unlock. A new app signature may require Keychain permission. Keep the Keychain entry named **Cove Blackbox · Relay**. Without it, the saved Terminal credentials cannot be opened.

Browser profiles use a non-exportable key in IndexedDB to protect saved room credentials in session and local storage. Display names and group titles are still readable in the browser profile. Clear site data only when you have another way back in. An unlocked browser profile or Mac login can still use its saved access. Browser protection assumes trusted application code. No automatic membership-based rotation or recovery escrow is provided.

## Names and groups

Run `messages` in Terminal. Enter `/name` to choose a display name or type `/name Alex Rivera` directly. At the Mac shell, `messages --name "Alex Rivera"` does the same thing. This changes the name on future messages across your current and new Terminal chats on this Mac. Previous messages keep their original name. Use `/alias Alex` for an exception in the current chat. A later `/name` resets those exceptions. Browser names are independent.

1. In **MESSAGES**, type `/group Study Circle` or use `/group` to choose a name interactively. Each group starts with an empty history. A two-device pairing stays separate.
2. Type `/invite`. Give the one-time PIN to one person privately. They choose **Enter PIN** in Relay or type `/connect` in Terminal.
3. Compare the labels. If they match, type `/approve` on the screen that showed the PIN. Repeat `/invite` and `/approve` for every additional person. Each PIN works once and has no time limit. Inside a named group, `/pin` also issues a group invite.
4. Alternatively, `/copy` gives you one reusable private link. Everyone who receives the link can join the same conversation, see the retained history, and invite others. Use `/rooms` and `/open 2` to switch conversations.

In the updated browser client, choose **New group**, then **Invite by PIN** or **Copy invite**. Group titles travel encrypted. Anyone in the room can invite someone else. Forgetting a group only removes your local access. Use a fresh group to exclude someone.

Hosted rooms and shared invitation links have no time limit. Relay keeps the **first 100 messages and first 8 files** in each room indefinitely. You can keep chatting and uploading after that. Relay keeps the latest 100 additional messages and up to 8 additional files for up to 24 hours each. If all 8 temporary file slots are full, wait for a slot to open. A paired chat can still be deleted by disconnecting.

Existing rooms automatically keep their earliest remaining messages and files. Relay cannot recover anything already deleted. Local previews and temporary tunnels end when their host stops.

## Connect your devices

1. On the other device, open your deployed Cluster Relay URL and tap **Show my PIN**. If a conversation is already open, tap **Rooms** first.
2. In Mac Terminal run `messages`. In **MESSAGES**, type `/connect`, press Return, and enter the eight digits at the hidden prompt. Keep both screens open.
3. Check the label on both screens. If the labels match, tap **Connect** on the device that displayed the PIN. Otherwise cancel and start over.

To start from Terminal, type `/pin` in **MESSAGES**. Choose **Enter PIN** in the other browser or use `/connect` in another Terminal chat. When the labels match, type `/approve` in the window that showed the PIN.

PINs have no time limit. Keep them private. Each PIN is for one person and requires a matching label and approval. Use **Later** or `/later` to save a pending PIN and return to chat. Resume on the same device and browser profile using **Show my PIN** or `/pin`, **Invite by PIN** or `/invite` in the same room, or **Enter PIN** or `/connect` with the same digits. Choose **Cancel** or `/cancel` to revoke a pending PIN. Clearing local data can prevent you from resuming a pending invitation.

The PIN locates the request. The devices use P-256 keys to generate the comparison label and encrypt the chat credential. The browser stores pending keys in IndexedDB. The Mac stores encrypted pending requests in owner-only `pin-*.json` files next to its saved rooms. Only use trusted devices. Both devices save the resulting chat so they can reconnect automatically.

For QR pairing, choose **Pair device** in **Cluster Control**. Scan the QR code with your phone’s camera and tap **Connect** in the browser.

Each scan starts a separate private conversation with the Mac. The QR code works once and has no time limit. Keep it private. Closing the pairing window requests cancellation. The code contains a private secret that unlocks a separate encrypted chat key. The relay consumes the ticket on first use. Neither private value is included in a request URL. Anyone who scans the code first can connect, so only show it to the intended device.

The Mac login agent and the browser remember the connection independently of notification permission. The browser saves its key in this profile, so use a trusted device and a regular browsing window. Clearing site data, switching profiles or opening a separate Home Screen app can require pairing again. Browser alerts still require permission. The updated relay keeps a paired connection until someone disconnects. History is limited separately as described above.

To end the connection on both devices, choose **Disconnect** in the browser, or use `/forget` in the paired Terminal chat and confirm. This deletes the paired conversation from the relay. Copies already saved elsewhere remain. Ordinary rooms and groups use shared invites. Forgetting one leaves other members connected.

## Chat in Mac Terminal

Run `messages` at the shell prompt in Mac Terminal or Cluster Control’s Ubuntu console. You can also choose **Messages** in Cluster Control. In Ubuntu, the command opens a Mac Terminal chat and waits for its first screen to appear. Enter chat commands in the window headed **MESSAGES**. The Terminal client works independently of the Linux VM. Enter a command and press Return. In an open conversation, type a message and press Return to send. Use the arrow keys to scroll and Esc to return from help or cancel a prompt.

| Command | Action |
| --- | --- |
| `/connect` | Enter the other device’s PIN at a hidden prompt. You can also type `/pair` followed by the PIN inside Messages. |
| `/pin` | Display a one-time eight-digit PIN. |
| `/later` | Save a pending PIN and return to chat. Repeat the original command to resume. |
| `/approve` or `/cancel` | Approve matching labels on the device that displayed the PIN, or cancel a pending request. |
| `/pair` | Show a one-time QR code to connect another device. From the Mac shell, use `messages --pair`. |
| `/join` | Paste a private invite into the masked prompt. Join each existing web room once. |
| `/new`, then `/copy` | Create a private room and copy its invite to the clipboard. Share it privately. |
| `/name Alex` | Set the name used on new messages in all your Terminal chats. |
| `/alias Alex` | Set a display name for this room only. |
| `/group Friends` | Create a group with its own history. |
| `/invite` | Generate a new one-time PIN for another member. |
| `/rooms`, then `/open 2` | List saved rooms and switch to one by number. |
| `/test` | Trigger a local test alert. |
| `/alerts off` or `/alerts on` | Disable or enable notifications and automatic Terminal opening for all saved rooms. |
| `/forget` | Disconnect both sides of a pairing, or remove a group or room from this Mac only. |
| `/quit` | Close the chat. Enabled alerts keep working. |

### If you expected a message from another device

Check `messages --check` on the Mac. For a new connection, use **Show my PIN** and `/connect`. Pairing cannot import a message sent in a separate room. To retrieve that history, open the **original conversation** on the other device and choose **Copy invite**. In **Cluster Control → Messages**, type `/join`, press Return, paste the full invite at the masked prompt and press Return again.

Use `/rooms` and `/open 2` to switch to a saved conversation by number. Match the six-character room label with the other device. If the original room was erased before the update, both devices need to join a fresh room and the sender needs to resend the message.

### If the chat does not appear

Run `messages --check` at the shell prompt. On the Mac, this checks the login agent and reports alerts and the number of saved rooms. In Ubuntu, it checks the link to the Mac without opening a window. An open chat reconnects automatically after a brief interruption. If a send was interrupted, check the conversation before retrying. Use `~/.local/bin/messages` in a Mac shell that cannot find the command.

The **Cluster Messages** login agent checks the hosted relay every few seconds while you are signed in, awake and online. It resumes after sleep or a connection loss. It can group a burst of new messages into one alert. New incoming messages open Terminal or bring it forward. A draft in another room stays put. History on first join and messages sent from this Terminal client do not trigger alerts. A browser or another device has a separate sender identity, even if it uses the same name. macOS Focus and notification settings control the banner and sound. The banner omits names and text. The Terminal window displays the conversation, including during screen sharing.

The Ubuntu launcher can request that the Mac open chat over the existing Lima connection. It checks the connection every 30 seconds and the Mac replaces a stalled session. Commands from a Mac shell without a terminal attached also request a Terminal window. The login agent checks for a running lab and reconnects after a restart. It never starts the VM. The guest receives only a one-byte acknowledgement. There are no shared folders, network ports or room credentials involved in launching from Ubuntu.

The login agent listens on an owner-only Unix socket. It keeps invite secrets, display names, sender and device IDs, expiry times and delivery cursors in `~/.local/share/cluster-workspace/terminal/rooms.json` with mode 0600. The file is encrypted under the Mac vault key. Older plaintext records migrate automatically at startup. Message text stays in memory. The agent asks the relay whether older saved rooms still exist. Turning alerts off keeps saved rooms. Use `/forget` to remove a saved invite. The web client has its own settings and storage.

## Run Cove and Cerberus in Cluster Control

Press **⌘K** in the panel, type a command, and press **Return**. The question mark beside **Run** shows examples. The command field works while Ubuntu is stopped.

| Command | Result |
| --- | --- |
| `cove` | Open an interactive Codex session in the Mac checkout at `~/Desktop/Projects/cluster-workspace`. Enter tasks in that Terminal window. The session uses your usual Codex account and permissions. |
| `cove offline` | Start an on-device chat in Mac Terminal. |
| `ceberus` or `cerberus` | Run a worked example and show the available experiments. |
| `ceberus discover` | Look for a recurrence and check it on additional cases. |
| `ceberus run n=60 moves=6,10 goals=0` | Analyze one finite system. |
| `ceberus test n=90 moves=1,3 period=2 delta=1` | Test a proposed rule and show the first counterexample if there is one. |
| `lean` or `cove lean` | Choose a trusted standalone `.lean` file to check on the Mac. |
| `lean example` | Check the proof for the 60-state example and show its theorem statements and axioms. |
| `lean --version` | Show the local Lean compiler version. |
| `cove app` or `ceberus open` | Launch the corresponding standalone Mac app. |

The panel typesets formulas and tables using Cove’s offline renderer. **Source** shows the LaTeX and **Copy Markdown** copies the report. Add `--json` to an experiment for the underlying data. A successful finite check is evidence for a conjecture. A general proof and a novelty check are separate tasks.

In **Open Linux Console**, the same experiment commands run directly in Ubuntu. Open a fresh console after installing the commands. `cove` opens a separate Mac Terminal in the Mac project. Files in Ubuntu’s `~/work` remain separate. The connection is scoped to that console, accepts only four fixed window choices and a connection check, and forwards no prompts, credentials, file paths or shell input to the Mac. Use `cove --check` in Ubuntu to check the connection. The Mac panel and Ubuntu launchers leave the public Relay service independent.

For maintenance, `mac/commands.patch` records the local panel, build script and Linux Console changes from version 1.4 to 1.5. It is already applied on this Mac. For a clean 1.4 source tree, use `git apply` from the local control source directory, then run its build script. Run `linux/install-cove` from this directory to refresh the Ubuntu user’s commands after a Cove engine update. It copies the local experiment and launcher files from this project and the installed Cove app. No VM administrator privileges are required. Run `python3 -B tests/commands.py` for the window routing and command isolation tests.

## Check Lean certificates on the Mac

The panel uses Lean and Mathlib 4.37.1 on this Mac. The file picker accepts one trusted Lean source file. Lean can execute code during compilation. The helper runs from the installed Mathlib directory and passes the selected path as a single argument. The panel sends no file to the VM, Relay or a remote compiler.

In Terminal, use `cluster-lean --example` or `cluster-lean "/path/to/MyProof.lean"`. The checks treat warnings as errors and stop after three minutes. For a project with its own dependencies, use its own Lake environment. Compilation alone does not establish which assumptions a theorem needs. Include `#print axioms MyTheorem` in the source and inspect the result for placeholders such as `sorryAx` and for any unproved assumptions.

[Cerberus60.lean](lean/Cerberus60.lean) proves that for moves \(6\) and \(10\) modulo \(60\), exactly the \(30\) odd states cannot reach \(0\). The proof is specific to those inputs. Other Cerberus runs still report finite checks.

To install on another Mac with Homebrew Python 3 and [Elan](https://lean-lang.org/install/) in `~/.elan`, run `lean/install` from this directory. The installer downloads the pinned [Mathlib project and cache](https://leanprover-community.github.io/install/project.html) on first use. Run `python3 -B tests/lean.py` to test the compiler and helper. Rebuild Cluster Control after changing `mac/MacCommands.swift`.

## Launch an app on this Mac

- In Cluster Control, choose **Cove** or **Cerberus Discovery Lab** in the **Mac apps** row. These buttons work independently of the VM and Relay.
- In a new Terminal Messages session, enter `/cove`, `/ceberus` or `/cerberus`. The client handles the command locally. A received message cannot launch an app.
- On a Mac, the Relay home screen offers the same two links under **Open on this Mac**. If a room is open, select **Rooms** first. A browser may ask to open the installed app. Refresh an older window to see the update.
- Links are fixed at `cove-mac://open` and `cerberus-lab://open`. They contain no invite, file, message or account information. The apps must be installed locally. The hosted site does not distribute them.

The panel integration for version 1.4 is recorded in `mac/desktop-apps.patch` against the local panel with Terminal and inbox support. It is already applied on this Mac. Both launch buttons use the Mac user’s Applications folder.

## Share a conversation on the web

1. Open your deployed Cluster Relay URL. Cloudflare hosts this address independently of the Mac. You can close Cluster Control or shut the computer down. **Share app** sends just the app link without a room secret.
2. Enter a display name or keep the generated guest name. Choose **New room** or **New group**.
3. Use **Copy invite** or **Share** inside the room. Send the link privately. Everyone with that link can read existing messages and send new ones. **Share app** on the home screen sends only the public app address. People with that address can create their own rooms.
4. Choose **Send file** in a room to encrypt and send one file up to 1 MiB. Other members see the file and can decrypt and download it. On your Mac, move it into **Cluster Control → Open folder** to put it in Project Inbox. ZIP contents are extracted and scanned locally before their source files are staged on GitHub's review branch.
5. Select **Alerts off** in the room, choose **Turn on**, and approve the browser prompt if you want notifications. Choose **Alerts on → Turn off** to disable them. Alerts contain no sender or message text.
6. **Rooms** returns to this tab’s list. **Forget room** removes the invite from this tab and this browser’s saved rooms. Other open tabs and anyone else with the invite keep their access. To exclude someone, start a fresh room and share its new link privately.

For iPhone and iPad, copy the invite first. Open the app in Safari, choose **Share → Add to Home Screen**, then launch from the Home Screen. Paste the invite into **Join** and enable alerts there. See [WebKit’s Home Screen Web Push guidance](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/).

The local fallback is available when the hosted address is unconfigured. Choose **Copy address** to use the temporary address manually. **Preview on Mac** is limited to this Mac. **Start sharing** uses a [Cloudflare Quick Tunnel](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/) for testing. Temporary sharing requires this Mac to stay awake, online and running Cluster Control. **Stop relay** or closing the app discards those in-memory rooms. Invites and alerts do not transfer between different addresses.

## Privacy and limits

- Each link contains a client-generated 256-bit random secret after the URL fragment marker. The app clears the address bar on opening it. Clipboard history, link scanners, browser extensions, sync or the channel carrying the invitation may retain the full link. Do not post it publicly.
- Web Crypto uses HKDF-SHA-256 to derive separate routing, display and AES-256-GCM keys. Each encrypted envelope uses a fresh random 96-bit IV. Message text, display name and sender label are encrypted. The relay receives a routing credential, random device handle, ciphertext, approximate size and timing. Hosting and push providers can see network metadata. The relay stores push endpoints for opted-in devices.
- A room is a shared secret. Names are unverified, there is no per-member revocation or forward secrecy, and a malicious member can impersonate someone else. Verify identities separately. You trust the device, browser and origin serving the JavaScript. This implementation has not had an independent security audit.
- Hosted rooms on the updated server have no expiry. The first 100 messages and 8 files stay indefinitely. Only later activity uses the 24-hour window and capacity limits above. The relay limits messages to 4 KiB and files to 1 MiB each. Files are encrypted in the browser before upload and are readable by everyone with the room invite. The room has a shared limit of 60 writes per minute. Downloads use the browser's normal save flow. Deletion cannot remove someone else’s copies or guarantee erasure of infrastructure backups.
- Session storage holds the encrypted credentials and name. Pairing, creating a group, joining by PIN, choosing Save room or enabling alerts also saves the room in this browser profile. Anyone with access to the profile may read it. The app checks with the relay when reopening a saved room. No message history goes to GitHub, Project Inbox, Tiberius, K3s or the Linux VM.
- Notifications are best effort. The service worker shows a generic alert and opens this app only. No external relay fallback, analytics, third-party page scripts or message caches are used. If a device is offline, the app keeps an unconfirmed draft in the open composer. Retry with the same text to reuse the previous encrypted packet.

## Local build and tests

The installed panel uses Homebrew Node and cloudflared in /opt/homebrew/bin. Its relay listens on a random loopback port. Only the web assets and messaging API are served. The messaging UI is compiled from mac/Relay.swift into Cluster Control. The other panel changes are recorded in mac/cluster-control.patch against version 1.1. This Mac already has that patch. Rebuild after edits with the existing local build command.

```sh
cd ~/Desktop/Projects/cluster-workspace/messages
node --test tests/relay.test.mjs tests/terminal.test.mjs
node tests/local.mjs
node tests/browser.mjs    # Playwright and Chrome, simulated notification transport
node tests/pair.mjs       # disposable phone and Terminal clients on loopback
node tests/pin.mjs        # pair both ways with a mobile browser and interactive Terminal
node tests/blackbox.mjs   # old-room migration, storage and v2 encryption
node tests/groups.mjs     # three participants, two PINs, reload, leaving, and browser-hosted group
node local.mjs            # optional standalone loopback server, Ctrl-C to stop
~/.local/share/cluster-workspace/control/build
linux/install             # install the launcher in a running Ubuntu lab
mac/install-terminal      # rebuild and restart the Mac login agent after Terminal changes
```

The Terminal installer builds `~/Applications/Cluster Messages.app`, links `~/.local/bin/messages`, and loads `~/Library/LaunchAgents/local.cluster-workspace.messages.plist`. Rebuilding the agent disconnects open chats, so finish drafts first. The agent requests local notification permission. To check it, open **System Settings → Notifications → Cluster Messages**. Run `launchctl print "gui/$(id -u)/local.cluster-workspace.messages"` to check the running service.

No browser permission is requested until a user enables room alerts. The tests cover the browser controls, signed push format and service worker separately. A physical phone and push provider are needed for a real background delivery check.

## Hosted Worker maintenance

The Worker variant runs independently of the Mac on its own Workers domain. SQLite-backed Durable Objects hold the rooms. Alarms only remove temporary overflow. Ciphertext for each attachment has its own database row. Do not reuse the chess domain, its Worker or its push keys. Check the Cloudflare account, service name, quotas and billing before publishing. This is a separate public service. Only room links grant access to message content.

The commands below assume the project-local Wrangler installation on this Mac. A dry run does not publish.

```sh
cd ~/Desktop/Projects/cluster-workspace/messages
wrangler="$HOME/.local/share/cluster-workspace/messages-tools/node_modules/.bin/wrangler"
"$wrangler" deploy --dry-run
"$wrangler" dev --local --ip 127.0.0.1 --port 49863
# In a separate terminal in this directory
node tests/worker.mjs
node tests/pair.mjs --worker
node tests/pin.mjs --worker
```

For a hosted Worker, set `VAPID_SUBJECT` to your own HTTPS or `mailto:` contact before generating push keys. Keep the generated key file private and outside the repository. Reuse the same file on updates so current subscriptions continue to work. For authorized updates, verify the Cloudflare account before deployment. Renew authentication with the scoped login command below only when needed.

```sh
# "$wrangler" login --use-keyring --scopes account:read user:read workers_scripts:write
"$wrangler" whoami
keys="$HOME/.local/share/cluster-workspace/messages-secrets/push.json"
test -f "$keys" && "$wrangler" deploy --secrets-file "$keys"
export RELAY_URL=https://cluster-control-relay.YOUR_ACCOUNT.workers.dev
node tests/worker.mjs "$RELAY_URL"
node tests/hosted.mjs "$RELAY_URL" --push
```

After verifying the HTTPS address and testing a room, save only the deployed root URL in ~/.local/share/cluster-workspace/control/relay-url. The panel accepts https URLs in the form cluster-control-relay.ACCOUNT.workers.dev. Reopen Cluster Control. **Messages** will open the hosted app. Move that file aside to return to preview and temporary sharing. Changing the local setting leaves the hosted deployment running.
