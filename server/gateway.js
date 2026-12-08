const PROVIDER = (process.env.GATEWAY_PROVIDER || 'sandbox').toLowerCase();

function luhnValid(num) {
  let sum = 0;
  let alt = false;
  for (let i = num.length - 1; i >= 0; i--) {
    let d = Number(num[i]);
    if (alt) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
    alt = !alt;
  }
  return num.length >= 12 && sum % 10 === 0;
}

export function detectBrand(number) {
  if (/^4/.test(number)) return 'visa';
  if (/^(5[1-5]|2[2-7])/.test(number)) return 'mastercard';
  if (/^3[47]/.test(number)) return 'amex';
  if (/^(606282|3841)/.test(number)) return 'hipercard';
  if (/^(4011|4312|4389|5041|5066|6362|6363)/.test(number)) return 'elo';
  return 'unknown';
}

function sandboxCharge(charge, payment) {
  const number = String(payment?.card_number || '').replace(/\D/g, '');
  if (payment?.method !== 'card') {
    return { approved: true, provider: 'sandbox', auth_code: 'SBX' + Math.random().toString(36).slice(2, 8).toUpperCase() };
  }
  if (!number || !luhnValid(number)) {
    return { approved: false, reason: 'cartão inválido', provider: 'sandbox' };
  }
  const cvv = String(payment.card_cvv || '');
  if (!/^\d{3,4}$/.test(cvv)) {
    return { approved: false, reason: 'cvv inválido', provider: 'sandbox' };
  }
  if (number.endsWith('0000')) {
    return { approved: false, reason: 'pagamento recusado pelo emissor', provider: 'sandbox' };
  }
  return { approved: true, provider: 'sandbox', auth_code: 'SBX' + Math.random().toString(36).slice(2, 8).toUpperCase(), brand: detectBrand(number) };
}

async function providerCharge(charge, payment) {
  if (PROVIDER === 'sandbox') return sandboxCharge(charge, payment);
  throw new Error(`provider "${PROVIDER}" requer integração: implemente providerCharge em server/gateway.js e defina GATEWAY_API_KEY`);
}

export const gateway = {
  provider: PROVIDER,
  charge: providerCharge,
};
