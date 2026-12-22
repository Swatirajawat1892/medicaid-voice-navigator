// Loaded only into the voice server of a full rehearsal (`--fake-provider`), by NODE_OPTIONS: what it would send to OpenAI goes to the
// stand-in on this computer (fake-realtime.mjs). Does nothing without REHEARSAL_PROVIDER_PORT, and refuses to work with a real key.
import http from "node:http";
import https from "node:https";
import net from "node:net";

const port = Number(process.env.REHEARSAL_PROVIDER_PORT);
if (port > 0) {
  if (process.env.OPENAI_API_KEY && !process.env.OPENAI_API_KEY.startsWith("rehearsal")) throw new Error("A rehearsal must not have a provider key.");
  process.env.OPENAI_API_KEY = "rehearsal-not-a-key";
  process.env.OPENAI_BASE_URL = `http://127.0.0.1:${port}/v1`;
  const request = https.request;
  // The WebSocket of the server has a fixed address.
  https.request = function (o, ...rest) {
    if (o?.host !== "api.openai.com") return request.call(this, o, ...rest);
    const to = { host: "127.0.0.1", port };
    return http.request({ ...o, ...to, protocol: "http:", defaultPort: port, createConnection: () => net.connect(to) }, ...rest);
  };
}
