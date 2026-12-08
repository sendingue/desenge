import crypto from 'node:crypto';

function tlv(id, value) {
  return id + String(value.length).padStart(2, '0') + value;
}

function crc16(payload) {
  let crc = 0xffff;
  for (const byte of Buffer.from(payload, 'utf8')) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i++) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

function sanitize(text, max) {
  return String(text).normalize('NFD').replace(/[^A-Za-z0-9 ]/g, '').toUpperCase().slice(0, max);
}

export function buildPixCode({ key, merchantName, merchantCity, amountCents, txid }) {
  const amount = (amountCents / 100).toFixed(2);
  const merchantAccount = tlv('00', 'br.gov.bcb.pix') + tlv('01', key);
  let payload =
    tlv('00', '01') +
    tlv('26', merchantAccount) +
    tlv('52', '0000') +
    tlv('53', '986') +
    (amountCents > 0 ? tlv('54', amount) : '') +
    tlv('58', 'BR') +
    tlv('59', sanitize(merchantName, 25) || 'GETRA') +
    tlv('60', sanitize(merchantCity, 15) || 'SAO PAULO') +
    tlv('62', tlv('05', sanitize(txid, 25) || '***'));
  payload += '6304';
  return payload + crc16(payload);
}

function mod10(block) {
  let sum = 0;
  let weight = 2;
  for (let i = block.length - 1; i >= 0; i--) {
    let d = Number(block[i]) * weight;
    if (d > 9) d -= 9;
    sum += d;
    weight = weight === 2 ? 1 : 2;
  }
  return String((10 - (sum % 10)) % 10);
}

function mod11(block) {
  let sum = 0;
  let weight = 2;
  for (let i = block.length - 1; i >= 0; i--) {
    sum += Number(block[i]) * weight;
    weight = weight === 9 ? 2 : weight + 1;
  }
  const rest = sum % 11;
  const dv = 11 - rest;
  return String(dv === 0 || dv === 1 || dv > 9 ? 1 : dv);
}

export function buildBoletoLine({ amountCents, reference }) {
  const bank = '237';
  const currency = '9';
  const dueFactor = String(1000 + (Math.floor(Date.now() / 86400000) % 8999));
  const amount = String(amountCents).padStart(10, '0');
  const seed = crypto.createHash('sha256').update(reference).digest();
  const free = Array.from(seed.subarray(0, 25)).map(b => String(b % 10)).join('');
  const withoutDv = bank + currency + dueFactor + amount + free;
  const barcodeDv = mod11(withoutDv);
  const f1 = bank + currency + free.slice(0, 5);
  const f2 = free.slice(5, 15);
  const f3 = free.slice(15, 25);
  const split = (s) => s.slice(0, 5) + '.' + s.slice(5);
  return [
    split(f1 + mod10(f1)),
    split(f2 + mod10(f2)),
    split(f3 + mod10(f3)),
    barcodeDv,
    dueFactor + amount,
  ].join(' ');
}

export function newReference() {
  return 'GETRA' + crypto.randomBytes(8).toString('hex').toUpperCase();
}
