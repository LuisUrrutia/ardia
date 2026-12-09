export async function readCappedText(body: ReadableStream<Uint8Array> | null, maxBytes: number, tooLarge: string): Promise<string> {
  if (!body) return "";
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let total = 0;
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new Error(tooLarge);
    }
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}
