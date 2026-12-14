import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { checkStudioRuntime, studioEnvironment } from "../../scripts/studio/development.mjs";

test("Studio preview uses its own profile and port with no debug socket or inherited provider configuration",()=>{
  const source={PATH:"runtime",PI_CODING_AGENT_DIR:"existing",PIORA_DESKTOP_DEV_USER_DATA:"ordinary",OPENAI_API_KEY:"private",
    PI_DESKTOP_TOKEN:"fixture",PIORA_DESKTOP_DEV_DEBUG_PORT:"2222",PIORA_STUDIO_HOME:"0",NODE_OPTIONS:"--require startup"};
  const env=studioEnvironment(source);
  assert.equal(env.PIORA_STUDIO_HOME,"1");
  assert.equal(env.PIORA_DESKTOP_DEV_PORT,"30149");
  assert.equal(env.PATH,"runtime");
  assert.equal(env.PIORA_DESKTOP_DEV_USER_DATA,join(process.cwd(),".piora-data","studio-dev"));
  assert.equal(env.PI_CODING_AGENT_DIR,join(env.PIORA_DESKTOP_DEV_USER_DATA,"agent"));
  assert.equal(env.PIORA_DEV_TSCONFIG,".verification/studio-dev/tsconfig.json");
  assert.equal(env.PIORA_DEV_DIST_DIR,".verification/studio-dev/next");
  assert.equal(env.PI_OFFLINE,"1");
  assert.equal(env.NEXT_TELEMETRY_DISABLED,"1");
  for (const name of ["PIORA_DESKTOP_DEV_DEBUG_PORT","PI_DESKTOP_TOKEN","OPENAI_API_KEY","NODE_OPTIONS"]) assert.ok(!(name in env));
  assert.equal(studioEnvironment({...source,PIORA_STUDIO_PORT:"31543"}).PIORA_DESKTOP_DEV_PORT,"31543");
  assert.throws(()=>studioEnvironment({...source,PIORA_STUDIO_PORT:"invalid"}));
  assert.throws(()=>studioEnvironment({...source,PIORA_STUDIO_PORT:"80"}));
});

test("Studio distinguishes missing dependencies from a missing Electron binary without running installers",async t=>{
  const root=await mkdtemp(join(tmpdir(),"piora-launcher-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const electron=join(root,"node_modules","electron");
  await assert.rejects(()=>checkStudioRuntime(root),/npm ci .*node node_modules\/electron\/install\.js/);
  await mkdir(join(electron,"dist"),{recursive:true});
  await writeFile(join(electron,"install.js"),'throw new Error("must not run")');
  const missing=/^Error: Local Electron is missing\. Run node node_modules\/electron\/install\.js/;
  await assert.rejects(()=>checkStudioRuntime(root),missing);
  await writeFile(join(electron,"path.txt"),"electron.exe\n");
  await assert.rejects(()=>checkStudioRuntime(root),missing);
  await writeFile(join(electron,"dist","electron.exe"),"fixture");
  await checkStudioRuntime(root);
});
