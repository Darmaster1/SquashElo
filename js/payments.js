// Squash ELO — Razorpay Payment Gateway + Direct UPI Fallback ($0/mo Setup)
(function (global) {
  'use strict';

  function loadRazorpayScript() {
    if (global.Razorpay) return Promise.resolve(true);
    return new Promise((resolve) => {
      const s = document.createElement('script');
      s.src = 'https://checkout.razorpay.com/v1/checkout.js';
      s.onload = () => resolve(true);
      s.onerror = () => resolve(false);
      document.head.appendChild(s);
    });
  }

  function isRazorpayReady() {
    const c = global.SQUASH_CONFIG || {};
    const dbReady = global.SquashDB && global.SquashDB.isCloudEnabled();
    return Boolean(c.RAZORPAY_KEY_ID && dbReady);
  }

  function buildUpiLink({ upiId, name, amountInr, note }) {
    const params = new URLSearchParams({
      pa: upiId,
      pn: name || 'Squash ELO Club',
      am: String(Number(amountInr).toFixed(2)),
      cu: 'INR',
      tn: note || 'Club / Tournament Fee',
    });
    return `upi://pay?${params.toString()}`;
  }

  /**
   * Launch Razorpay Checkout via Supabase Edge Functions:
   *  1) create-razorpay-order
   *  2) Razorpay modal (UPI / Cards / Netbanking)
   *  3) verify-razorpay-payment (HMAC-SHA256 verified server-side)
   */
  async function startRazorpayCheckout({
    groupSlug,
    groupName,
    playerId = null,
    payerName = 'Club Player',
    purpose = 'group_fee',
    tournamentId = null,
    amountInr,
    description = 'Club / Tournament Fee',
    onSuccess,
    onError,
  }) {
    const sb = global.SquashDB && global.SquashDB.getClient();
    if (!sb) {
      onError?.('Connect Supabase & Razorpay keys in config.js to run live/test Razorpay checkout.');
      return;
    }

    const loaded = await loadRazorpayScript();
    if (!loaded) {
      onError?.('Could not load Razorpay Checkout script. Check your internet connection.');
      return;
    }

    const { data: orderData, error: orderErr } = await sb.functions.invoke('create-razorpay-order', {
      body: {
        group_slug: groupSlug,
        player_id: playerId,
        payer_name: payerName,
        purpose,
        tournament_id: tournamentId,
        amount_inr: Number(amountInr),
        currency: (global.SQUASH_CONFIG && global.SQUASH_CONFIG.DEFAULT_CURRENCY) || 'INR',
      },
    });

    if (orderErr || !orderData?.order_id) {
      onError?.(orderErr?.message || orderData?.error || 'Could not create Razorpay order.');
      return;
    }

    const options = {
      key: orderData.key_id || (global.SQUASH_CONFIG && global.SQUASH_CONFIG.RAZORPAY_KEY_ID),
      amount: orderData.amount_paise,
      currency: orderData.currency || 'INR',
      name: groupName || 'Squash ELO',
      description,
      order_id: orderData.order_id,
      prefill: { name: payerName },
      theme: { color: '#0e3d2a' },
      handler: async function (response) {
        try {
          const { data: verData, error: verErr } = await sb.functions.invoke(
            'verify-razorpay-payment',
            {
              body: {
                razorpay_order_id: response.razorpay_order_id,
                razorpay_payment_id: response.razorpay_payment_id,
                razorpay_signature: response.razorpay_signature,
              },
            }
          );
          if (verErr || !verData?.verified) {
            onError?.(verErr?.message || verData?.error || 'Payment verification failed.');
            return;
          }
          onSuccess?.(verData.payment);
        } catch (err) {
          onError?.(err?.message || 'Verification error');
        }
      },
      modal: {
        ondismiss: function () {
          onError?.('Payment cancelled.');
        },
      },
    };

    const rzp = new global.Razorpay(options);
    rzp.on('payment.failed', (resp) => {
      onError?.(resp?.error?.description || 'Payment failed.');
    });
    rzp.open();
  }

  global.SquashPayments = {
    isRazorpayReady,
    buildUpiLink,
    startRazorpayCheckout,
  };
})(window);
