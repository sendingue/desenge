import crypto from 'node:crypto';
import { sha256 } from './chain.js';

export function generateWallet() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const pubJwk = publicKey.export({ format: 'jwk' });
  const privJwk = privateKey.export({ format: 'jwk' });
  return {
    address: addressFromPubJwk(pubJwk),
    publicJwk: pubJwk,
    privateJwk: privJwk,
  };
}

export function canonicalJwk(jwk) {
  const { crv, x, y } = jwk;
  return JSON.stringify({ crv, kty: 'EC', x, y });
}

export function addressFromPubJwk(pubJwk) {
  return 'GTC' + sha256(canonicalJwk(pubJwk)).slice(0, 40);
}

export function signTransaction(privateJwk, tx) {
  const key = crypto.createPrivateKey({ key: privateJwk, format: 'jwk' });
  const signature = crypto.sign('sha256', Buffer.from(txHashPreimage(tx)), key);
  return signature.toString('base64');
}

export function txHashPreimage(tx) {
  return JSON.stringify({
    from: tx.from,
    to: tx.to,
    amount: tx.amount,
    timestamp: tx.timestamp,
    nonce: tx.nonce ?? 0,
  });
}

export function txHash(tx) {
  return sha256(txHashPreimage(tx));
}

export function verifyTransaction(tx) {
  if (tx.type === 'coinbase') return true;
  if (!tx.pubKeyJwk || !tx.signature) return false;
  if (tx.from !== addressFromPubJwk(tx.pubKeyJwk)) return false;
  try {
    const key = crypto.createPublicKey({ key: tx.pubKeyJwk, format: 'jwk' });
    return crypto.verify(
      'sha256',
      Buffer.from(txHashPreimage(tx)),
      { key, dsaEncoding: 'ieee-p1363' },
      Buffer.from(tx.signature, 'base64'),
    );
  } catch {
    return false;
  }
}
