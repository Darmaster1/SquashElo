import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const keyId = Deno.env.get('RAZORPAY_KEY_ID');
    const keySecret = Deno.env.get('RAZORPAY_KEY_SECRET');
    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const serviceRole = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');

    if (!keyId || !keySecret || !supabaseUrl || !serviceRole) {
      return new Response(
        JSON.stringify({ error: 'Razorpay or Supabase secrets not configured on Edge Function.' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const body = await req.json();
    const {
      group_slug,
      player_id = null,
      payer_name = 'Club Member',
      purpose = 'group_fee',
      tournament_id = null,
      amount_inr,
      currency = 'INR',
    } = body;

    if (!group_slug || !amount_inr || Number(amount_inr) < 1) {
      return new Response(
        JSON.stringify({ error: 'Invalid group_slug or amount_inr (min 1).' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const amountPaise = Math.round(Number(amount_inr) * 100);
    const receipt = `sq_${group_slug.slice(0, 14)}_${Date.now().toString(36)}`;
    const auth = btoa(`${keyId}:${keySecret}`);

    const rzpRes = await fetch('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      headers: {
        Authorization: `Basic ${auth}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        amount: amountPaise,
        currency,
        receipt,
        notes: { group_slug, purpose, player_id: player_id || '', payer_name },
      }),
    });

    const rzpOrder = await rzpRes.json();
    if (!rzpRes.ok) {
      return new Response(
        JSON.stringify({ error: rzpOrder?.error?.description || 'Razorpay order creation failed.' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const supabase = createClient(supabaseUrl, serviceRole);
    const { error: dbErr } = await supabase.from('payments').insert({
      group_slug,
      player_id,
      payer_name,
      purpose,
      tournament_id,
      amount_paise: amountPaise,
      currency,
      razorpay_order_id: rzpOrder.id,
      status: 'created',
    });

    if (dbErr) {
      return new Response(
        JSON.stringify({ error: dbErr.message }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    return new Response(
      JSON.stringify({
        order_id: rzpOrder.id,
        amount_paise: amountPaise,
        currency,
        key_id: keyId,
      }),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  } catch (err) {
    return new Response(
      JSON.stringify({ error: err?.message || 'Unexpected error' }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});
