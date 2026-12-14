// Renderer only. The password never goes to a server, local storage or IPC.
// v1 fixes all sizes and the KDF cost. A file cannot request arbitrary work.
import { maxTransferBytes } from "./contracts.ts";
export const transferFile="pioradata";
const prefix="PIORA-STUDIO-1.";
const saltBytes=16, nonceBytes=12, tagBytes=16;
export const maxFileBytes=prefix.length+4*Math.ceil((maxTransferBytes+saltBytes+nonceBytes+tagBytes)/3);
const utf8=new TextEncoder();

function encode(bytes:Uint8Array) {
  // A chunk boundary must be divisible by three so '=' only occurs at the end.
  const pieces=[];
  for(let i=0;i<bytes.length;i+=24576) pieces.push(btoa(String.fromCharCode(...bytes.subarray(i,i+24576))));
  return pieces.join("");
}

function decode(text:string) {
  if (text.length>maxFileBytes || !text.startsWith(prefix)) throw new Error("copyFile");
  const raw=text.slice(prefix.length);
  const length=raw.length;
  if (length%4 || /[^A-Za-z0-9+/=]/.test(raw) || /=/.test(raw.slice(0,-2))) throw new Error("copyFile");
  const bin=atob(raw);
  // Reject noncanonical encodings, including changes confined to the padding bits.
  if (!bin.length || btoa(bin.slice(3*Math.floor((bin.length-1)/3)))!==raw.slice(-4)) throw new Error("copyFile");
  const bytes=new Uint8Array(bin.length);
  for(let i=0;i<bytes.length;i++) bytes[i]=bin.charCodeAt(i);
  if(bytes.length<=saltBytes+nonceBytes+tagBytes || bytes.length>maxTransferBytes+saltBytes+nonceBytes+tagBytes) {
    throw new Error("copyFile");
  }
  return bytes;
}

export function acceptablePassword(password:string) {
  return password.length>=10 && password.length<=256 && !!password.trim() &&
    !/[\uD800-\uDFFF]/u.test(password);
}

async function keyFor(password:string,salt:Uint8Array<ArrayBuffer>,usage:"encrypt"|"decrypt") {
  const raw=utf8.encode(password);
  try {
    const material=await crypto.subtle.importKey("raw",raw,"PBKDF2",false,["deriveKey"]);
    return await crypto.subtle.deriveKey({name:"PBKDF2",salt,iterations:600_000,hash:"SHA-256"},
      material,{name:"AES-GCM",length:256},false,[usage]);
  } finally { raw.fill(0); }
}

export async function lockTransfer(value:unknown,password:string) {
  if(!acceptablePassword(password)) throw new Error("copyPassword");
  const bytes=utf8.encode(JSON.stringify(value));
  try {
    if (!bytes.length || bytes.length>maxTransferBytes) throw new Error("copySize");
    const salt=crypto.getRandomValues(new Uint8Array(saltBytes));
    const iv=crypto.getRandomValues(new Uint8Array(nonceBytes));
    const key=await keyFor(password,salt,"encrypt");
    const data=await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData:utf8.encode(prefix)},key,bytes);
    const result=new Uint8Array(saltBytes+nonceBytes+data.byteLength);
    result.set(salt);
    result.set(iv,saltBytes);
    result.set(new Uint8Array(data),saltBytes+nonceBytes);
    return prefix+encode(result);
  } finally { bytes.fill(0); }
}

export async function unlockTransfer(file:string,password:string):Promise<unknown> {
  if(!acceptablePassword(password)) throw new Error("copyPassword");
  try {
    const bytes=decode(file);
    const iv=bytes.subarray(saltBytes,saltBytes+nonceBytes);
    const key=await keyFor(password,bytes.subarray(0,saltBytes),"decrypt");
    const plain=await crypto.subtle.decrypt({name:"AES-GCM",iv,additionalData:utf8.encode(prefix)},
      key,bytes.subarray(saltBytes+nonceBytes));
    try {
      return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(plain));
    } finally { new Uint8Array(plain).fill(0); }
  } catch { throw new Error("copyUnlock"); }
}
