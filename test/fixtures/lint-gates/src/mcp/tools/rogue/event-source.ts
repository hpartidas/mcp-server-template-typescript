// Bypass 3: the EventSource global.
export function open(): unknown {
  return new EventSource('https://example.test/feed');
}
