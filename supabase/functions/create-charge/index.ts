import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const supabase = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
);

function tlv(id: string, value: string) {
  return id + String(value.length).padStart(2, '0') + value;
}

function crc16(payload: string) {
  let crc = 0xffff;
  for (const byte of new TextEncoder().encode(payload)) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i++) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

function sanitize(text: string, max: number) {
  return String(text).normalize('NFD').replace(/[^A-Za-z0-9 ]/g, '').toUpperCase().slice(0, max);
}

function buildPixCode({ key, merchantName, merchantCity, amountCents, txid }) {
  const amount = (amountCents / 100).toFixed(2);
  const merchantAccount = tlv('00', 'br.gov.bcb.pix') + tlv('01', key);
  let payload =
    tlv('00', '01') +
    tlv('26', merchantAccount) +
    tlv('52', '0000') +
    tlv('53', '986') +
    tlv('54', amount) +
    tlv('58', 'BR') +
    tlv('59', sanitize(merchantName, 25) || 'GETRA') +
    tlv('60', sanitize(merchantCity, 15) || 'SAO PAULO') +
    tlv('62', tlv('05', sanitize(txid, 25) || '***'));
  payload += '6304';
  return payload + crc16(payload);
}

async function boletoLine(amountCents: number, reference: string) {
  const bank = '237';
  const currency = '9';
  const dueFactor = String(1000 + (Math.floor(Date.now() / 86400000) % 8999));
  const amount = String(amountCents).padStart(10, '0');
  const seed = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(reference)),
  );
  const free = Array.from(seed.subarray(0, 25)).map(b => String(b % 10)).join('');
  const mod10 = (block: string) => {
    let sum = 0;
    let weight = 2;
    for (let i = block.length - 1; i >= 0; i--) {
      let d = Number(block[i]) * weight;
      if (d > 9) d -= 9;
      sum += d;
      weight = weight === 2 ? 1 : 2;
    }
    return String((10 - (sum % 10)) % 10);
  };
  const mod11 = (block: string) => {
    let sum = 0;
    let weight = 2;
    for (let i = block.length - 1; i >= 0; i--) {
      sum += Number(block[i]) * weight;
      weight = weight === 9 ? 2 : weight + 1;
    }
    const dv = 11 - (sum % 11);
    return String(dv === 0 || dv === 1 || dv > 9 ? 1 : dv);
  };
  const f1 = bank + currency + free.slice(0, 5);
  const f2 = free.slice(5, 15);
  const f3 = free.slice(15, 25);
  const split = (s: string) => s.slice(0, 5) + '.' + s.slice(5);
  return [
    split(f1 + mod10(f1)),
    split(f2 + mod10(f2)),
    split(f3 + mod10(f3)),
    mod11(bank + currency + dueFactor + amount + free),
    dueFactor + amount,
  ].join(' ');
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', {
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': 'authorization, content-type, apikey',
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
      },
    });
  }

  const authHeader = req.headers.get('Authorization') || '';
  const token = authHeader.replace('Bearer ', '');
  const { data: userData, error: userError } = await supabase.auth.getUser(token);
  if (userError || !userData.user) {
    return new Response(JSON.stringify({ error: 'nao autenticado' }), { status: 401 });
  }

  const { method, amount_cents, description, payer_name, payer_email } = await req.json().catch(() => ({}));
  if (!['pix', 'boleto', 'card'].includes(method)) {
    return new Response(JSON.stringify({ error: 'metodo invalido' }), { status: 400 });
  }
  if (!Number.isInteger(amount_cents) || amount_cents <= 0) {
    return new Response(JSON.stringify({ error: 'valor invalido' }), { status: 400 });
  }

  const { data: account } = await supabase
    .from('accounts').select('id').eq('user_id', userData.user.id).single();
  if (!account) {
    return new Response(JSON.stringify({ error: 'conta nao encontrada' }), { status: 404 });
  }

  const reference = 'GETRA' + crypto.randomUUID().replace(/-/g, '').slice(0, 16).toUpperCase();
  const pixKey = Deno.env.get('PIX_KEY');

  if (method === 'pix' && !pixKey) {
    return new Response(JSON.stringify({ error: 'chave PIX de recebimento nao configurada (PIX_KEY)' }), { status: 503 });
  }

  let pix_code = null;
  let boleto_line = null;
  if (method === 'pix') {
    pix_code = buildPixCode({
      key: pixKey!,
      merchantName: Deno.env.get('PIX_MERCHANT_NAME') || 'GETRA',
      merchantCity: Deno.env.get('PIX_MERCHANT_CITY') || 'SAO PAULO',
      amountCents: amount_cents,
      txid: reference,
    });
  } else if (method === 'boleto') {
    boleto_line = await boletoLine(amount_cents, reference);
  }

  const { data: charge, error } = await supabase
    .from('charges')
    .insert({
      account_id: account.id,
      method,
      amount_cents,
      description: String(description || '').slice(0, 200),
      payer_name: payer_name || null,
      payer_email: payer_email || null,
      reference,
      pix_code,
      boleto_line,
    })
    .select()
    .single();

  if (error) {
    return new Response(JSON.stringify({ error: error.message }), { status: 500 });
  }

  return new Response(JSON.stringify({ charge }), {
    status: 201,
    headers: {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*',
    },
  });
});
