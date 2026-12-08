import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const supabase = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
);

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', {
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': 'authorization, content-type, x-getra-signature, apikey',
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
      },
    });
  }

  const secret = Deno.env.get('GATEWAY_WEBHOOK_SECRET') || '';
  const signature = req.headers.get('x-getra-signature') || '';
  const raw = await req.text();

  const key = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
  );
  const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(raw));
  const expected = 'sha256=' + Array.from(new Uint8Array(mac)).map(b => b.toString(16).padStart(2, '0')).join('');
  if (signature !== expected) {
    return new Response(JSON.stringify({ error: 'assinatura invalida' }), { status: 401 });
  }

  let event: { event?: string; reference?: string; gateway_auth_code?: string };
  try {
    event = JSON.parse(raw);
  } catch {
    return new Response(JSON.stringify({ error: 'json invalido' }), { status: 400 });
  }

  if (event.reference) {
    const { data: charge } = await supabase
      .from('charges').select('id, status').eq('reference', event.reference).single();

    if (charge) {
      if (event.event === 'payment.succeeded' && charge.status === 'pending') {
        await supabase.rpc('settle_charge', {
          p_charge_id: charge.id,
          p_auth_code: event.gateway_auth_code || null,
        });
      }
      if (event.event === 'payment.refunded' && charge.status === 'paid') {
        await supabase.from('charges')
          .update({ status: 'refunded', updated_at: new Date().toISOString() })
          .eq('id', charge.id);
      }
    }
  }

  return new Response(JSON.stringify({ received: true }), {
    headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
  });
});
