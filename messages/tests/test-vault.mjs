// Local-only test keys, never read from the Mac login agent.
import {randomBytes} from "node:crypto";
import {privateState as state} from "../terminal/rooms.mjs";
import {watch as run} from "../terminal/watch.mjs";
const keys=new Map();
function key(dir) {
  if (!keys.has(dir)) keys.set(dir,randomBytes(32));
  return keys.get(dir);
}
export const privateState=dir=>state(dir,key(dir));
export const watch=options=>run({...options,vaultKey:key(options.dir)});
