import {connectChat,runCommand} from "./connection.mjs";
import {execFile} from "node:child_process";
import {homedir} from "node:os";
import {join} from "node:path";
import {emitKeypressEvents} from "node:readline";
import {stdin,stdout} from "node:process";
import {pathToFileURL} from "node:url";
import {socketPath,directory} from "./rooms.mjs";
import {readFileSync} from "node:fs";
import {blackbox,random} from "../public/crypto.mjs";

// The Cove status command uses disposable data. It never attaches to the chat
// socket or opens saved conversations, and contains no provider calls.
async function blackboxCheck() {
  const seed=random(32),a=await blackbox(seed,2),b=await blackbox(seed,2);
  const sample={name:"Cove",text:random(16),sender:random(16)};
  const packet=await a.encrypt(sample);
  if ((await b.decrypt(packet)).text!==sample.text) throw Error("Blackbox message check failed.");
  const blob=new Blob([sample.text]);
  blob.name="sample.txt";
  const file=await a.upload(blob);
  if ((await b.displayFile(file)).name!==blob.name ||
      new TextDecoder().decode(await b.download(file))!==sample.text) throw Error("Blackbox attachment check failed.");
  let running=false;
  try {
    const status=JSON.parse(readFileSync(join(directory,"blackbox-status.json"),"utf8"));
    if (status.version===2 && Number.isSafeInteger(status.pid) && status.pid>0) {
      process.kill(status.pid,0);
      running=true;
    }
  } catch {}
  console.log("Cove Blackbox · Relay");
  console.log(running ? "Mac vault running · Keychain" : "Mac vault locked or unavailable. Unlock the Mac and check Cluster Messages.");
  console.log("Local check passed · AES-256-GCM messages, files and filenames");
  console.log("New rooms use separate keys. Older rooms keep their original encryption.");
  console.log("No chats or keys were sent to a language model.");
}

const esc="\x1b[";
const paint=(code,s)=>esc+code+"m"+s+esc+"0m";
const blue=s=>paint("96;1",s), green=s=>paint("92;1",s), gray=s=>paint("90",s), yellow=s=>paint("93",s);
const title=id=>id.slice(0,6).toUpperCase();
const clock=ms=>new Date(ms).toLocaleTimeString([],{hour:"2-digit",minute:"2-digit"});
// No untrusted control codes, OSC sequences, direction overrides or line breaks.
export const clean=s=>String(s).replace(/[\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]/gu," ");
const segmenter=new Intl.Segmenter();
const graphemes=s=>Array.from(segmenter.segment(s),p=>p.segment);
const width=s=>/\p{Extended_Pictographic}|[\u1100-\u115f\u2329\u232a\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe10-\ufe6f\uff01-\uff60\u{1f1e6}-\u{1f1ff}\u{20000}-\u{3ffff}]/u.test(s) ? 2 : 1;
function wrap(s,max) {
  let line="",n=0;
  const lines=[];
  for (const ch of graphemes(clean(s))) {
    const size=width(ch);
    if (n+size>max) {lines.push(line);line="";n=0;}
    line+=ch;n+=size;
  }
  lines.push(line);
  return lines;
}
const clip=(s,max)=>wrap(s,max)[0];
// Only locally typed commands reach this helper. No room content or
// user-supplied arguments are passed to Launch Services.
export function desktopApp(op) {
  const app=op==="cove" ? "Cove.app" : ["ceberus","cerberus"].includes(op) ? "Cerberus Discovery Lab.app" : null;
  return app && join(homedir(),"Applications",app);
}
const guide=[
  ["/blackbox","Show this room’s encryption"],["/name Alex","Set your name in all current and future chats"],
  ["/alias Alex","Set a name for this room only"],
  ["/group Friends","Start a named group"],
  ["/invite","Show a fresh PIN for one more person in this room"],
  ["/connect","Enter the other device’s PIN at a hidden prompt"],
  ["/pin","Show a one-time PIN for another device"],
  ["/approve","Connect after checking the labels match"],
  ["/later","Save the PIN and return to chat"],["/cancel","Revoke the pending PIN"],
  ["/pair","Connect a device with a one-time QR code"],
  ["/cove","Open Cove on this Mac"],["/ceberus","Open Cerberus Discovery Lab (also /cerberus)"],
  ["/new","Create a private room"],["/join","Paste an invite at a hidden prompt"],
  ["/copy","Copy a private link for multiple people"],
  ["/rooms","List saved rooms"],["/open 2","Switch to room 2"],["/forget","Remove the current room from this Mac"],
  ["/alerts on|off","Toggle notifications and automatic opening"],["/test","Test a local notification"],
  ["//text","Send a message starting with /"],["/quit","Close chat and keep alerts running"]
];

export function chat(path=socketPath) {
  if (!stdin.isTTY || !stdout.isTTY) throw Error("Run messages in an interactive Terminal window.");
  let reconnecting=false, announce=false, interrupted=false;
  let state, view="",note="",offset=0,buf=[],pos=0,waiting,serial=0,pasting=false,ended=false,started=false;
  const active=()=>state?.rooms.find(r=>r.id===state.selected);
  const transmit=data=>link.send(data);
  const index=id=>state.rooms.findIndex(r=>r.id===id)+1;
  let redraw;
  function draw() {
    if (!redraw) redraw=setImmediate(render);
  }
  function render() {
    redraw=undefined;
    if (!state || ended) return;
    const W=Math.max(28,(stdout.columns||80)-2), H=Math.max(8,stdout.rows||24), room=active();
    const lines=[], body=[];
    const add=(s,style=x=>x)=>body.push(...wrap(s,W).map(style));
    const alerts=!state.rooms.length ? "No rooms joined" : state.alerts ? "Alerts "+state.status : "Alerts off";
    const heading=room ? "  /  "+(room.group ? clip(room.group,Math.max(5,W-43))+" · " : "")+title(room.id) : "";
    const space=W-8-heading.length-alerts.length;
    lines.push(blue("MESSAGES")+heading+" ".repeat(Math.max(1,space))+
      (alerts==="Alerts On" ? green(alerts) : yellow(alerts)));
    if (room) {
      const status=room.offline ? "Reconnecting…" : room.ready ? "Connected" : "Connecting…";
      const duration=room.permanent ? (room.link ? "Paired" : room.group ? "Group" : "Room")+" · No expiry" :
        room.link==="paired" ? "Paired device  ·  24h history" :
        "Ends "+new Date(room.expires).toLocaleString([],{weekday:"short",hour:"numeric",minute:"2-digit"});
      lines.push(gray(clip(status+"  ·  "+clean(room.name)+"  ·  "+duration,W)));
    } else lines.push(gray(clip("Cluster Relay  /  "+(state.name ? "As "+state.name : "Private chat")+"  ·  /name to change",W)));
    lines.push(gray("─".repeat(W)));
    if (state.pairing) {
      const p=state.pairing;
      add("");
      if (p.groupInvite) {
        add("Invite to "+(room?.group || (room ? title(room.id) : "this room")),green);
        if (!room?.permanent) add("Older browsers need a /copy link. Group PINs require updated clients.",yellow);
        add("Only approve someone you trust with this room’s history and future messages.",yellow);
      }
      if (p.approved) {
        add("Approved. Waiting for the other device to connect…",green);
      } else if (p.match) {
        add("Compare this label on both devices",green);
        add("  "+p.match,blue);
        add(p.owner ? "If both labels match, type /approve." : "If both labels match, approve on the device that showed the PIN.");
        add("If they differ, type /cancel.",yellow);
      } else {
        add("Your one-time PIN",green);
        add("  "+p.pin,blue);
        add("On the other device, choose Enter PIN or type /connect in Messages.");
        if (p.groupInvite) add("Use /copy for a link that requires your approval.",gray);
        add("Type /later to return to chat or /cancel to revoke this PIN.",gray);
      }
      add(p.expires ? "Expires at "+clock(p.expires) : "Single use · No time limit",gray);
    } else if (view==="name" || view==="group") {
      add(view==="name" ? "Choose your Terminal display name" : "Name your new group",green);
      if (view==="name") {
        add("New messages in all your chats will use this name. Earlier messages keep the old one.");
        if (room?.name || state.name) add("Current name · "+(room?.name || state.name),gray);
      } else add("Use /invite for each person, or /copy for a link everyone can use.");
    } else if (view==="connect") {
      add("Enter the other device’s eight-digit PIN",green);
      add("On the other device, choose Show my PIN or type /pin in Messages.");
    } else if (view==="help") {
      for (const [cmd,label] of guide) body.push(blue(cmd.padEnd(17))+clip(label,W-17));
      add("↑ ↓  Scroll     Esc  Back     Enter  Send",gray);
    } else if (state.rooms.length && (view==="rooms" || !room)) {
      add("Your rooms   ·   /open followed by a number",green);
      state.rooms.forEach((r,i)=>add((r.id===room?.id ? " › " : "   ")+(i+1)+"   "+title(r.id)+"   "+(r.group ? r.group+"   ·   " : "")+r.name+
        (r.link==="paired" ? "   Paired device" : r.link==="pending" ? "   Waiting for scan" : "")+
        (r.offline ? "   Reconnecting…" : "")));
    } else if (!room) {
      add("");
      add("Connect your devices",green);
      add("Type /connect to enter the other device’s PIN, or /pin to show yours.");
      add("For a QR code, type /pair.");
      add("Both devices remember this chat. Use /name to set your name.",gray);
      add("");
      add("Start a conversation",green);
      add("Use /group to start a group and /invite for each new person.");
      add("For an existing room, type /join and paste its private invite.");
      add("Use /new to create a different room, then /copy to invite someone.");
    } else if (room.link && !state.messages.length) {
      add(room.link==="pending" ? "Scan the QR code to connect." : "Device connected. Type a message below.",green);
    } else if (!state.messages.length) {
      add(room.ready ? "Room ready" : "Loading conversation…",green);
      add(room.permanent ? "Use /invite for one PIN per person, or /copy for a shared link." :
        "Use /copy to invite multiple people. Group PINs require updated clients.");
      add("Anyone with the link can read and send messages.",gray);
      if (state.savedThrough!==undefined) add("First 100 messages and 8 files stay. Later activity lasts up to 24h.",gray);
    } else {
      for (const msg of state.messages) {
        if (msg.invalid) {add("A message could not be verified.",yellow);continue;}
        const name=msg.mine ? "You" : clip(msg.name,Math.min(24,W-16));
        body.push((msg.mine ? green : blue)(name)+"  "+gray(clock(msg.at)+(msg.seq>state.savedThrough ? "  ·  Up to 24h" : "")));
        for (const line of wrap(msg.text,W-2)) body.push("  "+line);
      }
    }
    const height=H-7;
    offset=Math.min(Math.max(offset,0),Math.max(0,body.length-height));
    // Lists and help open at the top. Conversations open at the newest message.
    if (view==="help" || view==="rooms") lines.push(...body.slice(offset,offset+height));
    else lines.push(...body.slice(Math.max(0,body.length-height-offset),body.length-offset));
    while (lines.length<H-4) lines.push("");
    lines.push(gray("─".repeat(W)));
    const hint=state.pairing ? "/later  Save for later   ·   /cancel  Cancel PIN" :
      view==="name" || view==="group" ? "1–30 characters. Return to save, Esc to cancel." :
      view==="connect" ? "Enter to pair, Esc to cancel." :
      view==="join" ? "Paste the invite here. Enter to join, Esc to cancel." :
      view==="forget" ? (room?.link ? "Disconnect both devices and delete this chat? Type yes or press Esc." : "Remove this room? Type yes to confirm or press Esc.") :
      view==="help" || view==="rooms" ? "↑ ↓  Scroll     Esc  Back" :
      offset ? "↓  Scroll down   End  Latest" :
      view ? "Esc  Back    /help  Commands" :
      "/name  /group  /invite  /connect  /pin  /rooms  /new  /join  /copy  /help  /quit";
    lines.push(reconnecting ? yellow("Reconnecting to chat…") : note ? yellow(clip(note,W)) : gray(clip(hint,W)));
    const prefix=waiting ? "Working… " : state.pairing ? "Pair › " : view==="connect" ? "PIN › " :
      view==="name" ? "Name › " : view==="group" ? "Group › " : view==="join" ? "Invite › " : room && !view ? "Send › " : "› ";
    const input=buf.join("").trimStart();
    const masked=["join","connect"].includes(view) || /^\/(join|connect|pair|pin)\s|^https:\/\//i.test(input) ||
      !room && /^\d/.test(input);
    const shown=masked ? buf.map(()=>"•") : buf;
    let start=pos, used=0;
    while (start>0 && used+width(shown[start-1])<W-prefix.length-1) used+=width(shown[--start]);
    lines.push(green(prefix)+clip(shown.slice(start).join(""),Math.max(2,W-prefix.length)));
    const output=lines.map((s,i)=>esc+(i+1)+";1H"+esc+"2K"+s).join("");
    const ready=announce && !reconnecting;
    announce=false;
    stdout.write(esc+"?25l"+output+esc+H+";1H"+esc+"2K"+esc+(H-1)+";"+(prefix.length+used+1)+"H"+esc+"?25h",
      ready ? ()=>transmit({op:"ready"}) : undefined);
  }
  function done(message="") {
    if (ended) return;
    ended=true;
    if (started) {
      stdin.setRawMode(false);
      stdout.write(esc+"?2004l"+esc+"?25h"+esc+"0m"+esc+"?1049l");
    }
    if (message) console.log(message);
    stdin.pause();
    link.close();
  }
  const reset=()=>{buf=[];pos=0;note="";offset=0;};
  function submit() {
    const line=buf.join("").trim();
    if (!line) return;
    const id=state.selected;
    let [op,...rest]=line.split(/\s+/),text=rest.join(" ");
    if (state.pairing && !/^\/(approve|cancel|copy|later|quit|q|exit)$/i.test(line)) {
      reset();note="Finish pairing before sending messages.";return;
    }
    if (view==="name" || view==="group") {op=view;text=line;}
    else if (view==="connect" || !id && !view && /^\d[\d -]*$/.test(line)) {op="connect";text=line;}
    else if (view==="join") {op="join";text=line;}
    else if (view==="forget") {
      reset();view="";
      if (line!=="yes") {note="Kept this room.";return;}
      op="forget";
    } else if (line.includes("#pair=")) {
      reset();note="Scan the pairing code on the other device. Nothing was sent.";return;
    } else if (line.startsWith("https://") && (line.includes("#join=") || line.includes("#request=") || !id)) {op="join";text=line;}
    else if (!line.startsWith("/") || line.startsWith("//")) {
      if (!id || view) {note="Open a room, or press Esc to return to the chat.";return;}
      op="send";text=line.startsWith("//") ? line.slice(1) : line;
    } else {
      op=op.slice(1).toLowerCase();
      if (["quit","q","exit"].includes(op)) return done(state.alerts ? "Chat closed. Alerts remain on." : "Chat closed.");
      if (text && (op==="pair" || op==="pin")) op="connect";
      if (op==="add" || (op==="pin" && active()?.group)) op="invite";
      if (op==="invite" && text) {reset();note="Use /invite, then have the other person enter your PIN.";return;}
      if (op==="new" && text) op="group";
      if (["rooms","help","forget"].includes(op) || (["join","connect","name","group"].includes(op) && !text)) {
        reset();view=op;return;
      }
      if (op==="blackbox") {
        reset();view="";
        note=!active()?.suite ? "Cove Blackbox · Run cove blackbox at the shell for a local check." :
          active().suite===2 ? "Cove Blackbox v2 · Separate message, file and filename keys." :
          "Cove Blackbox · Original AES-256-GCM room. File names remain visible.";
        return;
      }
      const app=desktopApp(op);
      if (app) {
        reset();view="";
        if (text) {note="Use /"+op+" without arguments.";return;}
        note="Opening "+(op==="cove" ? "Cove" : "Cerberus Discovery Lab")+"…";
        execFile("/usr/bin/open",[app],{timeout:8000},err=>{
          note=err ? "Could not open the app. Check your Applications folder." : "Opened on this Mac.";
          draw();
        });
        return;
      }
      if (op==="open") {
        const next=state.rooms[Number(text)-1];
        if (!next) {reset();note="Use /rooms to find a room number.";return;}
        op="select";text=next.id;
      }
      if (!["pin","invite","group","connect","approve","cancel","later","pair","new","join","name","alias","copy","select","test","alerts"].includes(op)) {
        reset();note="Unknown command. Type /help.";return;
      }
    }
    waiting={n:++serial,op};
    note="";
    transmit({...waiting,id:op==="select" ? text : id,text});
  }
  function receive(event) {
    if (event.type==="state") {
      if (!started) start();
      if (!state || reconnecting) {
        const previous=state?.selected;
        if (reconnecting && previous && previous!==event.selected && event.rooms.some(r=>r.id===previous)) {
          reconnecting=false;
          transmit({op:"select",id:previous});
          reconnecting=true;
          return;
        }
        if (reconnecting) note=interrupted ? "Reconnected. Check the chat before retrying." : "Connected.";
        interrupted=false;
        reconnecting=false;
        announce=true;
      }
      if (state?.selected!==event.selected) {
        offset=0;
        if (state?.selected && !event.selected) {
          reset();
          view="";
          note="Room expired or removed from this Mac.";
        }
      }
      if (state?.pairing && !event.pairing) {reset();view="";}
      state=event;
    } else if (event.type==="notice") {
      note=event.message;
    } else if (event.type==="focus") {
      stdout.write(esc+"1t"+esc+"5t");
      if (event.count && state.status!=="On") stdout.write("\x07");
      if (state.pairing || view==="connect") {
        note="Finish pairing, then use /rooms to view other chats.";
      } else if (event.id && event.id!==state.selected) {
        if (buf.length || waiting || ["name","group","join","forget"].includes(view)) {
          note=(event.count ? "New message in room " : "Connected to room ")+index(event.id)+". Use /open "+index(event.id)+" when ready.";
        } else {
          view="";offset=0;
          transmit({op:"select",id:event.id});
          note=event.count ? "New private message" : "Connected.";
        }
      } else if (event.count && !["name","group","join","forget"].includes(view)) {
        note="New private message";
        if (!buf.length) {offset=0;view="";}
      }
    } else if (waiting && event.type==="done" && event.request===waiting.n) {
      const retry=event.error && waiting.op==="send";
      if (!retry) {reset();view=event.error && waiting.op==="connect" ? "connect" : "";}
      note=event.error ? (retry ? "Send unconfirmed. " : "")+event.error : event.message || "";
      if (waiting.op==="join" && !event.error && state.messages.length)
        note="Room opened. Loaded "+state.messages.length+" earlier message"+(state.messages.length===1 ? "." : "s.");
      waiting=undefined;
    }
    draw();
  }
  function start() {
    started=true;
    stdin.setRawMode(true);
    stdout.write(esc+"?1049h"+esc+"?2004h"+esc+"2J");
    emitKeypressEvents(stdin);
    stdin.on("keypress",(ch,key={})=>{
      if (key.ctrl && ["c","d"].includes(key.name)) return done();
      if (!state || waiting || reconnecting) return;
      if (key.name==="paste-start") {pasting=true;return;}
      if (key.name==="paste-end") {pasting=false;draw();return;}
      if (pasting) {
        if (ch && buf.length<4096) {buf.splice(pos++,0,clean(ch));}
        return;
      }
      note="";
      if (key.name==="escape") {reset();view="";}
      else if (key.name==="return" || key.name==="enter") submit();
      else if (key.name==="backspace" && pos>0) buf.splice(--pos,1);
      else if (key.name==="delete") buf.splice(pos,1);
      else if (key.name==="left") pos=Math.max(0,pos-1);
      else if (key.name==="right") pos=Math.min(buf.length,pos+1);
      else if (key.name==="up" || key.name==="pageup") offset+=(["help","rooms"].includes(view) ? -1 : 1)*(key.name==="up" ? 1 : stdout.rows-8);
      else if (key.name==="down" || key.name==="pagedown") offset-=(["help","rooms"].includes(view) ? -1 : 1)*(key.name==="down" ? 1 : stdout.rows-8);
      else if (key.name==="home" || key.ctrl && key.name==="a") pos=0;
      else if (key.name==="end" || key.ctrl && key.name==="e") {pos=buf.length;offset=0;}
      else if (key.ctrl && key.name==="u") reset();
      else if (!key.ctrl && !key.meta && ch && !/[\p{Cc}]/u.test(ch) && buf.length<4096)
        buf.splice(pos++,0,clean(ch));
      draw();
    });
    stdin.resume();
    stdout.on("resize",draw);
    for (const signal of ["SIGTERM","SIGHUP","SIGINT"]) process.once(signal,()=>done());
  }
  const link=connectChat(path,{
    receive,
    offline() {
      if (!started) {console.log("Starting Cluster Messages…");return;}
      reconnecting=true;
      pasting=false;
      interrupted=!!waiting;
      waiting=undefined;
      draw();
    },
    failed() {
      process.exitCode=1;
      done("Chat listener unavailable. Check Cluster Messages in Login Items, then run messages --check.");
    }
  });
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const check=process.argv[2]==="--check";
  const pair=process.argv[2]==="--pair";
  if (process.argv[2]==="--blackbox") await blackboxCheck();
  else if (process.argv[2]==="--name") runCommand(false,false,process.argv.slice(3).join(" "));
  else if (check || pair || !stdin.isTTY || !stdout.isTTY) runCommand(check,pair);
  else chat();
}
