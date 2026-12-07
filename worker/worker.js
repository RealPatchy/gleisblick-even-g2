// Speech-to-text proxy for BenchMate and GleisBlick (Cloudflare Worker + Workers AI Whisper).
// POST /stt   body: audio/wav (16 kHz mono PCM from the G2 mic), max ~20 s
// GET  /      health check
// GET  /selftest  (legacy: needs MeloTTS, which Cloudflare retired on 2026-11-20; use test/fixtures instead)
const MAX_BYTES = 700000;
const PROMPT = 'Electronics workbench. Resistor values like 4.7 kOhm, 4k7, 220 Ohm, 10k, 1 MOhm. ' +
  'Chips: NE555, LM358, 74HC595, ULN2003, 7805, LM317, AMS1117, BC547, 2N3904, IRLZ44N. LED 5 volt blue.';
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-App',
};
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

function toBase64(buf) {
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

async function transcribe(env, base64, prompt = PROMPT) {
  const res = await env.AI.run('@cf/openai/whisper-large-v3-turbo', {
    audio: base64, task: 'transcribe', initial_prompt: prompt, vad_filter: true,
  });
  return (res && res.text ? res.text : '').trim();
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === 'OPTIONS') return new Response(null, { headers: CORS });

    if (request.method === 'GET' && url.pathname === '/') return json({ ok: true, service: 'benchmate-stt' });

    if (request.method === 'GET' && url.pathname === '/selftest') {
      const tts = await env.AI.run('@cf/myshell-ai/melotts', { prompt: 'Four point seven kilo ohm', lang: 'en' });
      const text = await transcribe(env, tts.audio);
      return json({ ok: true, text });
    }

    if (request.method === 'POST' && url.pathname === '/stt') {
      if (request.headers.get('X-App') !== 'benchmate') return json({ error: 'forbidden' }, 403);
      const buf = await request.arrayBuffer();
      if (buf.byteLength < 1000) return json({ text: '' });
      if (buf.byteLength > MAX_BYTES) return json({ error: 'audio too long' }, 413);
      try {
        // GleisBlick passes station names as a hint (?app=gleisblick&prompt=...)
        const hint = url.searchParams.get('app') === 'gleisblick' ? (url.searchParams.get('prompt') || '').slice(0, 240) : '';
        return json({ text: await transcribe(env, toBase64(buf), hint || PROMPT) });
      } catch (e) {
        return json({ error: 'stt failed', detail: String(e) }, 502);
      }
    }
    return json({ error: 'not found' }, 404);
  },
};
