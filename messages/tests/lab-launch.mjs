// Requires the running lab and linux/install. Run before activating the Mac
// listener so the test owns the guest's single launcher socket.
import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {join} from "node:path";
import {homedir} from "node:os";
import {listenForLab} from "../terminal/lab.mjs";

let calls=0;
const stop=listenForLab(async()=>{calls++;return true;});
const base=join(homedir(),".local/share");
const lab=cmd=>promisify(execFile)(join(base,"cluster-workspace/bin/limactl"),
  ["shell","--workdir=/home/ubuntu/work","lab","--","/bin/bash","-lc",cmd],
  {env:{...process.env,LIMA_HOME:join(base,"pc-lab")},timeout:12000});
try {
  const check=await lab("messages --check");
  assert.match(check.stdout,/connected to the Mac/);
  assert.equal(calls,0);
  const res=await lab("command -v messages && messages");
  assert.match(res.stdout,/\/usr\/local\/bin\/messages/);
  assert.match(res.stdout,/Cluster Messages opened/);
  assert.equal(calls,1);
  const second=await lab("messages");
  assert.match(second.stdout,/Check the Cluster Messages/);
  assert.equal(calls,1);
  console.log("PASS Ubuntu command, Mac launch request, acknowledgement, and duplicate suppression.");
} finally {stop();}
