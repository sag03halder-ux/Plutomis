/**
 * Incremental Server-Sent Events parser. Feed it the accumulated buffer after
 * every network chunk: it returns the complete messages and the unconsumed rest.
 * Chunk boundaries can fall anywhere (mid line, mid "\n\n", mid UTF-8 handled by
 * the caller's TextDecoder), so nothing is emitted until a blank line arrives.
 */

export interface SseMessage {
  event: string;
  data: unknown;
}

export function parseSse(buffer: string): { messages: SseMessage[]; rest: string } {
  const messages: SseMessage[] = [];
  let rest = buffer.replace(/\r\n/g, "\n");
  let end: number;
  while ((end = rest.indexOf("\n\n")) !== -1) {
    const block = rest.slice(0, end);
    rest = rest.slice(end + 2);
    let event = "message";
    const data: string[] = [];
    for (const line of block.split("\n")) {
      if (!line || line.startsWith(":")) continue; // blank or keep-alive comment
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
    }
    if (data.length === 0) continue;
    try {
      messages.push({ event, data: JSON.parse(data.join("\n")) });
    } catch {
      // a malformed message must not kill the stream
    }
  }
  return { messages, rest };
}
