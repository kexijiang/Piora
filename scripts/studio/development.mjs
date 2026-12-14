import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { acquireRunLock, isolatedEnvironment, startProcess, stopProcess } from "../desktop-e2e/lifecycle.mjs";

const root = resolve(import.meta.dirname,"../..");

export function studioEnvironment(source, paths) {
  const profile=join(root,".piora-data","studio-dev");
  const port=Number(source.PIORA_STUDIO_PORT?.trim() || "30149");
  if (!paths && (!Number.isInteger(port) || port<1024 || port>65535)) {
    throw new Error("PIORA_STUDIO_PORT must be between 1024 and 65535.");
  }
  const env=isolatedEnvironment(source,paths ?? {
    profile, agent:join(profile,"agent"),dist:".verification/studio-dev/next",
    tsconfig:".verification/studio-dev/tsconfig.json",port,
  });
  // A CDP port is reserved only by the test harness, never the user launcher.
  if (!paths?.debugPort) delete env.PIORA_DESKTOP_DEV_DEBUG_PORT;
  env.PIORA_STUDIO_HOME="1";
  env.PIORA_DESKTOP_DEV_NEXT_READY_TIMEOUT_MS="180000";
  return env;
}

// Electron's package entry may download a binary. Check the two local
// installation stages separately without importing it or touching the network.
export async function checkStudioRuntime(directory = root) {
  const electron = join(directory,"node_modules","electron");
  const present = path=>stat(path).then(info=>info.isFile(),()=>false);
  if (!await present(join(electron,"install.js"))) {
    throw new Error("Project dependencies are missing. Run npm ci in "+directory+
      ", then node node_modules/electron/install.js to install Electron.");
  }
  const binary=(await readFile(join(electron,"path.txt"),"utf8").catch(()=>"")).trim();
  if (!binary || !await present(join(electron,"dist",binary))) {
    throw new Error("Local Electron is missing. Run node node_modules/electron/install.js in "+directory+" and retry.");
  }
}

async function launch() {
  const [major,minor]=process.versions.node.split(".").map(Number);
  if (major<22 || (major===22 && minor<19)) throw new Error("Node.js 22.19 or newer is required.");
  const env=studioEnvironment(process.env);
  await checkStudioRuntime();
  const parent=join(root,".verification");
  await mkdir(parent,{recursive:true});
  const release=await acquireRunLock(join(parent,"desktop-e2e.lock"));
  let active,interrupted=false;
  const stop=()=>{
    if (interrupted) return;
    interrupted=true;
    if (active) void stopProcess(active).catch(error=>console.error(error.message));
  };
  for (const signal of ["SIGTERM","SIGINT","SIGHUP"]) process.once(signal,stop);
  try {
    await mkdir(join(parent,"studio-dev"),{recursive:true});
    await writeFile(join(root,env.PIORA_DEV_TSCONFIG),JSON.stringify({
      extends:"../../tsconfig.json",compilerOptions:{tsBuildInfoFile:"./web.tsbuildinfo"},
      include:["../../**/*.ts","../../**/*.tsx"],
    }));
    console.log("Piora Studio · development\nProfile: "+env.PIORA_DESKTOP_DEV_USER_DATA+
      "\nPort: "+env.PIORA_DESKTOP_DEV_PORT+"\nExit from the Piora File menu to stop the launcher.");
    for (const script of ["prepare-development.mjs","dev-desktop.mjs"]) {
      if (interrupted) break;
      active=startProcess(process.execPath,[join(root,"scripts",script)],{cwd:root,env,stdio:"inherit"});
      const result=await active.exited;
      active=undefined;
      if (result.error) throw new Error(result.error);
      if (!interrupted && result.code!==0) throw new Error(basename(script)+" exited with "+String(result.code ?? result.signal));
    }
    if (interrupted) process.exitCode=130;
  } finally {
    for (const signal of ["SIGTERM","SIGINT","SIGHUP"]) process.removeListener(signal,stop);
    await release();
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url) {
  if (process.argv.includes("--help")) {
    console.log("npm run dev:studio\nStart the development desktop on 127.0.0.1:30149 with separate .piora-data/studio-dev storage. Override the port with PIORA_STUDIO_PORT.");
  } else launch().catch(error=>{console.error(error.message);process.exitCode=1;});
}
