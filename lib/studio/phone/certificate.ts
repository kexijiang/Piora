import { generateKeyPairSync, randomBytes, sign, X509Certificate } from "node:crypto";
import { isIPv4 } from "node:net";

/** Minimal DER for one short-lived, self-signed P-256 server certificate. Node/OpenSSL owns the key and signature. */
function der(tag: number, ...parts: Buffer[]) {
  const body = Buffer.concat(parts);
  if (body.length > 65535) throw new RangeError("DER value too large");
  const size = body.length < 128 ? [body.length] : body.length < 256 ? [129, body.length] : [130, body.length >> 8, body.length & 255];
  return Buffer.concat([Buffer.from([tag, ...size]), body]);
}
const seq = (...parts: Buffer[]) => der(0x30, ...parts);
const oid = (hex: string) => der(0x06, Buffer.from(hex, "hex"));
function utc(timestamp: number) {
  return der(0x17, Buffer.from(new Date(timestamp).toISOString().replace(/\D/g, "").slice(2, 14) + "Z"));
}
export function createIdentity(host: string) {
  if (!isIPv4(host)) throw new Error("An IPv4 address is required");
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const serial = randomBytes(16);
  serial[0] = (serial[0] & 0x3f) | 0x40;
  const algorithm = seq(oid("2a8648ce3d040302")); // ecdsa-with-SHA256
  const name = seq(der(0x31, seq(oid("550403"), der(0x0c, Buffer.from("Piora")))));
  const now = Date.now();
  const validity = seq(utc(now - 300_000), utc(now + 86_400_000));
  const altNames = seq(der(0x87, Buffer.from(host.split(".").map(Number))));
  const extensions = seq(
    seq(oid("551d11"), der(0x04, altNames)),
    seq(oid("551d13"), der(0x01, Buffer.from([255])), der(0x04, seq())),
    seq(oid("551d25"), der(0x04, seq(oid("2b06010505070301")))),
  );
  const data = seq(der(0xa0, der(0x02, Buffer.from([2]))), der(0x02, serial), algorithm, name, validity, name,
    publicKey.export({ type: "spki", format: "der" }), der(0xa3, extensions));
  const certificate = new X509Certificate(seq(data, algorithm, der(0x03, Buffer.from([0]), sign("sha256", data, privateKey))));
  if (!certificate.verify(publicKey) || !certificate.checkIP(host) || certificate.ca) throw new Error("Could not prepare the local identity");
  return { cert: certificate.toString(), key: privateKey.export({ type: "pkcs8", format: "pem" }), fingerprint: certificate.fingerprint256 };
}
