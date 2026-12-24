import {generateKeyPairSync} from "node:crypto";
import {writeFileSync, mkdirSync} from "node:fs";
import {homedir} from "node:os";
import {join} from "node:path";
import {pathToFileURL} from "node:url";

export function pushKeys() {
  const {privateKey, publicKey} = generateKeyPairSync("ec",{namedCurve:"prime256v1"});
  const pub = publicKey.export({format:"jwk"});
  return {
    VAPID_SUBJECT:process.env.VAPID_SUBJECT || "mailto:maintainer@example.invalid",
    VAPID_PUBLIC_KEY:Buffer.concat([Buffer.from([4]),Buffer.from(pub.x,"base64url"),Buffer.from(pub.y,"base64url")]).toString("base64url"),
    VAPID_PRIVATE_JWK:JSON.stringify(privateKey.export({format:"jwk"}))
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const folder = join(homedir(),".local/share/cluster-workspace/messages-secrets");
  mkdirSync(folder, {recursive:true, mode:0o700});
  const file = join(folder, "push.json");
  writeFileSync(file, JSON.stringify(pushKeys()), {mode:0o600,flag:"wx"});
  console.log("Created new Worker push keys in " + file);
}
