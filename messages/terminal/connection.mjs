// The launch agent is normally already running. A fresh login, an update or
// a broken pipe can leave the command racing the agent's Unix socket.
import {createConnection} from "node:net";
import {createInterface} from "node:readline";
import {execFile} from "node:child_process";
import {homedir} from "node:os";
import {join} from "node:path";
import {socketPath} from "./rooms.mjs";

function launchctl(...args) {
  return new Promise(resolve=>execFile("/bin/launchctl",args,
    {timeout:4000,maxBuffer:32768},err=>resolve(!err)));
}

async function startAgent() {
  const domain="gui/"+process.getuid();
  const label="local.cluster-workspace.messages";
  if (!await launchctl("print",domain+"/"+label)) {
    await launchctl("bootstrap",domain,join(homedir(),"Library/LaunchAgents",label+".plist"));
  }
  await launchctl("kickstart",domain+"/"+label);
}

// Do not resend an interrupted command. It may already have succeeded.
export function connectChat(path,{receive,offline,failed}) {
  let closed=false, client, timer, attempts=0, online=false;
  const send=data=>{
    if (closed || !online || !client?.writable) return false;
    client.write(JSON.stringify(data)+"\n");
    return true;
  };
  function connect() {
    if (closed) return;
    const socket=client=createConnection(path);
    const handshake=setTimeout(()=>socket.destroy(),3000);
    socket.on("error",()=>socket.destroy());
    const reader=createInterface({input:socket,crlfDelay:Infinity});
    reader.on("error",()=>socket.destroy());
    reader.on("line",line=>{
      if (closed || client!==socket) return;
      let event;
      try {event=JSON.parse(line);} catch {socket.destroy();return;}
      if (!online) {
        if (event.type!=="state") {socket.destroy();return;}
        clearTimeout(handshake);
        online=true;
        attempts=0;
      }
      receive(event);
    });
    socket.once("close",()=>{
      clearTimeout(handshake);
      if (closed || client!==socket) return;
      online=false;
      if (++attempts===1) offline();
      if (path===socketPath && (attempts===2 || attempts===10)) void startAgent();
      if (attempts>=22) {failed();return;}
      timer=setTimeout(connect,Math.min(1250,attempts*150));
    });
  }
  connect();
  return {send,close(){
    closed=true;
    clearTimeout(timer);
    client?.destroy();
  }};
}

export function deliveryStatus({alerts,status,rooms}) {
  const online=rooms.filter(room=>room.ready && !room.offline && room.link!=="pending").length;
  const summary="Cluster Messages is running. Saved rooms: "+rooms.length+".";
  if (!rooms.length)
    return summary+" No rooms are being watched. In Messages use /connect for a PIN or /join with Copy invite for an existing room.";
  return summary+" Connected: "+online+". Alerts "+(alerts ? status : "off")+
    (rooms.some(room=>room.link==="pending") ? ". Waiting for a device to scan." : ".");
}

// A non-interactive shell has no screen to draw into. Request an actual
// Terminal window, just like the Ubuntu command, and wait for its first frame.
export function runCommand(check=false,pair=false,name) {
  let requested=false;
  const link=connectChat(socketPath,{
    receive(event) {
      if (event.type==="state" && !requested) {
        if (check) {
          console.log(deliveryStatus(event));
          link.close();
          return;
        }
        requested=true;
        link.send({op:name!==undefined ? "name" : pair ? "pair" : "launch",text:name,n:1});
      } else if (event.type==="done" && event.request===1) {
        link.close();
        if (event.error) {console.error(event.error);process.exitCode=1;}
        else console.log((pair || name!==undefined) ? event.message : "Cluster Messages opened in Mac Terminal.");
      }
    },
    offline(){requested=false;},
    failed(){
      console.error("Cluster Messages could not reach its login agent. Check Login Items in System Settings.");
      process.exitCode=1;
      link.close();
    }
  });
}
