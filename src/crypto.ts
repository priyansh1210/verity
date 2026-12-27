import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID, sign, verify } from 'node:crypto';

export type Keys = { key: string; secret: string };

export const sha256 = (text: string | Buffer) => createHash('sha256').update(text).digest('hex');

/** JSON with sorted keys, so two parties always sign and hash the same bytes. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : 1));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export function newKeys(): Keys {
  const { x, d } = generateKeyPairSync('ed25519').privateKey.export({ format: 'jwk' });
  return { key: x!, secret: d! };
}

/** An agent's id is the hash of its public key, so claiming an id means proving you hold that key. */
export const idOf = (key: string) => sha256(key).slice(0, 32);

export const signText = (keys: Keys, text: string) =>
  sign(null, Buffer.from(text), createPrivateKey({ key: { kty: 'OKP', crv: 'Ed25519', x: keys.key, d: keys.secret }, format: 'jwk' })).toString('base64url');

export function isSignedBy(key: string, text: string, signature: string): boolean {
  try {
    return verify(null, Buffer.from(text), createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: key }, format: 'jwk' }), Buffer.from(signature, 'base64url'));
  } catch {
    return false; // malformed key or signature
  }
}

const requestText = (method: string, path: string, time: string, nonce: string, body: string) =>
  [method, path, time, nonce, sha256(body)].join('\n');

/** Every request is signed over its method, path, time, one-time nonce and body. */
export function signRequest(keys: Keys, method: string, path: string, body: string): Record<string, string> {
  const time = String(Date.now());
  const nonce = randomUUID();
  return { 'x-agent': idOf(keys.key), 'x-time': time, 'x-nonce': nonce, 'x-signature': signText(keys, requestText(method, path, time, nonce, body)) };
}

export const isRequestSignedBy = (key: string, h: { time: string; nonce: string; signature: string }, method: string, path: string, body: string) =>
  isSignedBy(key, requestText(method, path, h.time, h.nonce, body), h.signature);
