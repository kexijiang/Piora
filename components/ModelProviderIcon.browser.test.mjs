import test from "node:test";
import assert from "node:assert/strict";
import { createBrowserFixture,fixtureUrl } from "../scripts/fixtures/react-page.mjs";

const code=String.raw`
import { createRoot } from "react-dom/client";
import { Suspense,useState } from "react";
import { ModelProviderIcon } from "@/components/ModelProviderIcon";

function View(){
  const [count,change]=useState(0);
  return <Suspense fallback={<p>Loading whole app</p>}>
    <button onClick={()=>change(count+1)}>Change {count}</button>
    <ModelProviderIcon provider="qwen" modelId="qwen3" size={20}/>
    <ModelProviderIcon provider="other-gateway" size={16}/>
  </Suspense>;
}
createRoot(document.getElementById("root")).render(<View/>);
`;

test("with brand chunks held, custom and known placeholders preserve layout and leave the surrounding UI usable",
  {timeout:90000},async t=>{
    const {page,pageErrors}=await createBrowserFixture(t,code);
    let release;
    const blocked=new Promise(resolve=>{release=resolve;});
    const chunks=[];
    await page.route("**/*.js",async route=>{
      const file=new URL(route.request().url()).pathname;
      if (file!=="/bundle.js") {
        chunks.push(file);
        await blocked;
      }
      return route.fallback();
    });
    const known=page.locator('[data-model-brand="qwen"]');
    const unknown=page.locator('[data-model-brand="custom"]');
    const placeholder=slot=>slot.locator("svg[data-model-placeholder]");
    const box=async slot=>{
      const {width,height}=await slot.boundingBox();
      return [width,height];
    };
    try {
      await page.goto(fixtureUrl,{waitUntil:"domcontentloaded"});
      await placeholder(known).waitFor();
      await placeholder(unknown).waitFor();
      await page.getByRole("button",{name:"Change 0"}).click();
      await page.getByRole("button",{name:"Change 1"}).waitFor();
      assert.equal(await page.getByText("Loading whole app").count(),0);
      assert.deepEqual(await box(known),[20,20]);
      assert.deepEqual(await box(unknown),[16,16]);
      assert.deepEqual(await box(placeholder(known)),[20,20]);
      assert.deepEqual(await box(placeholder(unknown)),[12,12]);
      assert.ok(chunks.length>0);
    } finally {release();}
    for (const slot of [known,unknown]) {
      await placeholder(slot).waitFor({state:"detached"});
      await slot.locator("svg").first().waitFor();
    }
    assert.deepEqual(await box(known),[20,20]);
    assert.deepEqual(await box(unknown),[16,16]);
    assert.deepEqual(pageErrors,[]);
  });
