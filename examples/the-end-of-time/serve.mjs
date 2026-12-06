import { createServer } from "node:http";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";

// Serve the portable work only. Its renderer, sounds and fonts all run locally.
const exhibit = new URL("index.html", import.meta.url);
await stat(exhibit);
const port = Number(process.argv[2] || 41287);
const server = createServer((request,response)=>{
  const path = new URL(request.url,"http://localhost").pathname;
  if ((request.method !== "GET" && request.method !== "HEAD") || !["/","/index.html"].includes(path)) {
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200,{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-cache","X-Content-Type-Options":"nosniff"});
  if (request.method === "HEAD") response.end();
  else createReadStream(exhibit).on("error",()=>response.destroy()).pipe(response);
});
server.listen(port,"127.0.0.1",()=>console.log("http://127.0.0.1:" + server.address().port + "/"));
