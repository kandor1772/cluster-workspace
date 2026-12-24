// Listen for the single Ubuntu launcher action over Lima's existing connection.
// The guest cannot supply a URL, arguments, a room ID or any chat operations.
import {spawn} from "node:child_process";
import {existsSync} from "node:fs";
import {join} from "node:path";
import {homedir} from "node:os";

export function listenForLab(open,home=homedir()) {
  const base=join(home,".local/share");
  const lab=join(base,"pc-lab");
  const lima=join(base,"cluster-workspace/bin/limactl");
  let child, stopped=false, next=0, timer;
  function connect() {
    if (stopped) return;
    // Never start a stopped VM to run the launcher.
    if (!existsSync(join(lab,"lab/ssh.sock")) || !existsSync(lima)) {
      timer=setTimeout(connect,2000);
      return;
    }
    child=spawn(lima,["shell","--workdir=/home","lab","--","/usr/local/bin/messages","--listen"],{
      cwd:home,env:{HOME:home,PATH:"/usr/bin:/bin:/usr/sbin:/sbin",LIMA_HOME:lab},
      stdio:["pipe","pipe","ignore"]
    });
    const session=child;
    // The guest checks in every 30 seconds. Re-establish a stalled SSH
    // session even if the transport never signaled a disconnect after sleep.
    const watchdog=setTimeout(()=>session.kill(),75000);
    session.on("error",()=>{});
    session.stdin.on("error",()=>{});
    session.stdout.setEncoding("utf8");
    let partial="";
    session.stdout.on("data",chunk=>{
      partial+=chunk;
      while (partial.includes("\n")) {
        const i=partial.indexOf("\n");
        const line=partial.slice(0,i);
        partial=partial.slice(i+1);
        if (stopped) continue;
        if (line==="PING") {
          watchdog.refresh();
          session.stdin.write("1");
          continue;
        }
        if (line!=="OPEN") continue;
        watchdog.refresh();
        const now=Date.now();
        if (now<next) {session.stdin.write("0");continue;}
        next=now+3000;
        Promise.resolve().then(open).then(success=>{
          if (!success) next=0;
          if (!stopped && session.stdin.writable) session.stdin.write(success ? "1" : "E");
        }).catch(()=>{
          next=0;
          if (!stopped && session.stdin.writable) session.stdin.write("E");
        });
      }
      if (partial.length>32) session.kill();
    });
    session.once("close",()=>{
      clearTimeout(watchdog);
      child=undefined;
      if (!stopped) timer=setTimeout(connect,2000);
    });
  }
  connect();
  return ()=>{stopped=true;clearTimeout(timer);child?.stdin.end();child?.kill();};
}
