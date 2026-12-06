import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import test from "node:test";

// Follow the platform launcher's implementation. Axios is now owned by common,
// so resolving only from the wrapper could miss a stale nested dependency.
const cliRequire = createRequire(new URL("../node_modules/@deveco/deveco-cli/cli.js", import.meta.url));
const implementationRequire = createRequire(cliRequire.resolve("@deveco/deveco-cli-common/dist/cli.js"));
const axios = implementationRequire("axios");
const forge = implementationRequire("node-forge");

test("DevEco CLI resolves the fixed Axios and preserves Node HTTP requests and cancellation", async t => {
  assert.equal(axios.VERSION, "1.20.0");
  const server = createServer((request, response) => {
    if (request.url === "/slow") return;
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ method: request.method, path: request.url }));
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });
  const baseURL = `http://127.0.0.1:${server.address().port}`;
  const client = axios.create({ baseURL, proxy: false, timeout: 1000 });
  const response = await client.get("/check", { params: { product: "default" } });
  assert.equal(response.status, 200);
  assert.deepEqual(response.data, { method: "GET", path: "/check?product=default" });
  await assert.rejects(client.get("/slow", { signal: AbortSignal.timeout(25) }), error => axios.isCancel(error));
});

test("DevEco's node-forge verifies valid RSA signatures and rejects extra DigestAlgorithm elements", () => {
  const { privateKey, publicKey } = forge.pki.rsa.generateKeyPair(1024);
  const digest = forge.md.sha256.create().update("Piora DevEco dependency regression");
  const digestBytes = digest.digest().getBytes();
  assert.equal(publicKey.verify(digestBytes, privateKey.sign(digest)), true);

  const { asn1 } = forge;
  const digestInfo = asn1.create(asn1.Class.UNIVERSAL, asn1.Type.SEQUENCE, true, [
    asn1.create(asn1.Class.UNIVERSAL, asn1.Type.SEQUENCE, true, [
      asn1.create(asn1.Class.UNIVERSAL, asn1.Type.OID, false, asn1.oidToDer(forge.pki.oids.sha256).getBytes()),
      asn1.create(asn1.Class.UNIVERSAL, asn1.Type.NULL, false, ""),
      asn1.create(asn1.Class.UNIVERSAL, asn1.Type.NULL, false, ""),
    ]),
    asn1.create(asn1.Class.UNIVERSAL, asn1.Type.OCTETSTRING, false, digestBytes),
  ]);
  const malformedSignature = privateKey.sign(asn1.toDer(digestInfo).getBytes(), "NONE");
  assert.throws(() => publicKey.verify(digestBytes, malformedSignature), /DigestInfo/);
});
