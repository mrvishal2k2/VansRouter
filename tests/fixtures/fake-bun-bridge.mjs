#!/usr/bin/env node
import http from "node:http";

const server = http.createServer((req, res) => {
  if (req.method !== "POST" || req.url !== "/fetch") {
    res.writeHead(404).end("not found");
    return;
  }
  let raw = "";
  req.on("data", (chunk) => { raw += chunk; });
  req.on("end", () => {
    let payload = {};
    try { payload = JSON.parse(raw); } catch { res.writeHead(400).end("bad request"); return; }
    if (String(payload.url || "").includes("/fail")) {
      res.writeHead(502, { "content-type": "application/json", "x-opencode-bridge-error": "1" });
      res.end(JSON.stringify({ error: { message: "bridge boom" } }));
      return;
    }
    if (String(payload.url || "").includes("/stream")) {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      res.write('data: {"chunk":1}\n\n');
      setTimeout(() => {
        res.write('data: {"chunk":2}\n\n');
        res.end();
      }, 5);
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(payload));
  });
});

server.listen(0, "127.0.0.1", () => {
  console.log(`PORT ${server.address().port}`);
});
