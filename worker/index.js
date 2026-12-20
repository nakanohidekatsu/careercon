// キャリコン面接ボイス練習 — Gemini API 中継（Cloudflare Worker）
// Gemini APIキーは Cloudflare の秘密の設定（GEMINI_KEY）に保存し、ここには書かない。
// 許可したサイト（ALLOWED_ORIGINS）からの呼び出しだけを Google に中継する。

const ALLOWED_ORIGINS = [
  "https://nakanohidekatsu.github.io",
  "http://localhost:8000",
];
const UPSTREAM = "https://generativelanguage.googleapis.com";
const MODEL_CALL = /^\/v1beta\/models\/[A-Za-z0-9.\-]+:(streamGenerateContent|generateContent)$/;
const MAX_BODY = 512 * 1024; // 512KB

export default {
  async fetch(req, env) {
    const origin = req.headers.get("Origin") || "";
    if (!ALLOWED_ORIGINS.includes(origin)) {
      return new Response("Forbidden", { status: 403 });
    }
    const cors = {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      "Access-Control-Max-Age": "86400",
      "Vary": "Origin",
    };
    if (req.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: cors });
    }

    const url = new URL(req.url);
    const path = url.pathname;
    const isList = req.method === "GET" && path === "/v1beta/models";
    const isCall = req.method === "POST" && MODEL_CALL.test(path);
    if (!isList && !isCall) {
      return new Response("Not found", { status: 404, headers: cors });
    }
    if (!env.GEMINI_KEY) {
      return new Response(JSON.stringify({ error: { message: "GEMINI_KEY is not set on the relay" } }),
        { status: 500, headers: { ...cors, "Content-Type": "application/json" } });
    }

    let body;
    if (isCall) {
      body = await req.arrayBuffer();
      if (body.byteLength > MAX_BODY) {
        return new Response("Payload too large", { status: 413, headers: cors });
      }
    }

    const upstream = await fetch(UPSTREAM + path + url.search, {
      method: req.method,
      headers: { "Content-Type": "application/json", "x-goog-api-key": env.GEMINI_KEY },
      body,
    });

    const headers = new Headers();
    const ct = upstream.headers.get("Content-Type");
    if (ct) headers.set("Content-Type", ct);
    for (const [k, v] of Object.entries(cors)) headers.set(k, v);
    return new Response(upstream.body, { status: upstream.status, headers });
  },
};
