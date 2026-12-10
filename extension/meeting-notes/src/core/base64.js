// Base64 for audio chunks that cross from the Meet page to the service worker (a runtime Port carries JSON, not binary).
// Plain functions with no dependency, so they run in a content script (inlined by the build), in the service worker and under node:test.

const STEP = 0x8000;

export function bytesToBase64(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let out = "";
  for (let i = 0; i < u8.length; i += STEP) out += String.fromCharCode.apply(null, u8.subarray(i, i + STEP));
  return btoa(out);
}

export function base64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
