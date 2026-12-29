/**
 * Bun child process: HTTP surface for proxying one fetch at a time.
 * Started by opencodeBunBridge.js; prints "PORT <n>" once listening.
 */

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname !== "/fetch" || req.method !== "POST") {
      return new Response("not found", { status: 404 });
    }
    let payload;
    try {
      payload = await req.json();
    } catch {
      return new Response("bad request", { status: 400 });
    }
    try {
      const init = {
        method: payload.method || "GET",
        headers: payload.headers || {},
        body: payload.body ?? undefined,
        signal: req.signal,
      };
      if (payload.proxy) init.proxy = payload.proxy;
      const upstream = await fetch(payload.url, init);
      const headers = new Headers();
      for (const name of ["content-type", "cache-control", "retry-after", "x-opencode-log-id", "server-timing"]) {
        const value = upstream.headers.get(name);
        if (value) headers.set(name, value);
      }
      return new Response(upstream.body, { status: upstream.status, headers });
    } catch (err) {
      return new Response(JSON.stringify({ error: { message: err?.message || String(err) } }), {
        status: 502,
        headers: { "content-type": "application/json", "x-opencode-bridge-error": "1" },
      });
    }
  },
});

console.log(`PORT ${server.port}`);
