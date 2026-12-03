// Bypass 3: the WebSocket global.
export function open(): WebSocket {
  return new WebSocket('wss://example.test/feed');
}
