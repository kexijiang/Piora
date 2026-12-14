import assert from "node:assert/strict";

/** Only hold the first chat transport of this isolated session. The
 * application, its initial state, replies and tool are real. */
export async function withLateStream(context,id,work) {
  const {page,waitUntil}=context;
  const pattern=url=>url.pathname==="/api/agent/"+id+"/events" && url.searchParams.get("transport")==="delta";
  const release=Promise.withResolvers();
  const done=Promise.withResolvers();
  let held,timedOut=false;
  const intercept=async route=>{
    if (held) return route.continue();
    held=route.request();
    try {
      await release.promise;
      await route.continue();
    } finally { done.resolve(); }
  };
  await page.route(pattern,intercept);
  const timer=setTimeout(()=>{ timedOut=true;release.resolve(); },40000);
  try {
    await work(()=>waitUntil(()=>!!held,"held the original session stream"));
    assert.ok(held);
    assert.equal(timedOut,false,"the first interaction did not arrive until the stream was released");
  } finally {
    clearTimeout(timer);
    release.resolve();
    if (held) await done.promise;
    await page.unroute(pattern,intercept);
  }
  return held;
}
