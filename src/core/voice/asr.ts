import { randomUUID } from 'node:crypto';
import { gunzipSync } from 'node:zlib';

export const ASR_ENDPOINT = 'wss://openspeech.bytedance.com/api/v3/sauc/bigmodel_async';

export function buildAsrHeaders(auth: {
  appId: string;
  accessToken: string;
  resourceId?: string;
  connectId?: string;
}): Record<string, string> {
  return {
    'X-Api-App-Key': auth.appId,
    'X-Api-Access-Key': auth.accessToken,
    'X-Api-Resource-Id': auth.resourceId ?? 'volc.bigasr.sauc.duration',
    'X-Api-Connect-Id': auth.connectId ?? randomUUID(),
  };
}

function encodeFrame(typeAndFlags: number, format: number, payload: Uint8Array): Uint8Array {
  const frame = new Uint8Array(8 + payload.byteLength);
  frame.set([0x11, typeAndFlags, format, 0x00]);
  new DataView(frame.buffer).setUint32(4, payload.byteLength);
  frame.set(payload, 8);
  return frame;
}

export function encodeFullClientRequest(opts: { rate?: number; language?: string } = {}): Uint8Array {
  const payload = {
    user: { uid: 'kanshan-user' },
    audio: { format: 'pcm', rate: opts.rate ?? 16000, bits: 16, channel: 1, language: opts.language },
    request: { model_name: 'bigmodel', enable_itn: true, enable_punc: true },
  };
  return encodeFrame(0x10, 0x10, new TextEncoder().encode(JSON.stringify(payload)));
}

export function encodeAudioChunk(pcm16: Uint8Array, isLast: boolean): Uint8Array {
  return encodeFrame(isLast ? 0x22 : 0x20, 0x00, pcm16);
}

export function decodeAsrServerFrame(frame: Uint8Array): { text: string; isFinal: boolean; error?: string } {
  const version = frame[0] >>> 4;
  const headerSize = (frame[0] & 0x0f) * 4;
  const type = frame[1] >>> 4;
  const flags = frame[1] & 0x0f;
  const compression = frame[2] & 0x0f;
  const isError = type === 0x0f;
  const isFinal = isError || Boolean(flags & 0x02);

  try {
    if (version !== 1 || headerSize < 4 || frame.byteLength < headerSize) {
      throw new Error('invalid frame header');
    }
    if (type !== 0x09 && !isError) throw new Error('unsupported server message type');
    if (compression > 1) throw new Error('unsupported compression');

    const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
    // Error responses carry an error code where a normal response may carry a sequence.
    const sizeOffset = headerSize + (isError || (flags & 0x01) ? 4 : 0);
    const start = sizeOffset + 4;
    if (start > frame.byteLength) throw new Error('missing payload length');
    const length = view.getUint32(sizeOffset);
    if (length > frame.byteLength - start) throw new Error('truncated payload');

    const payload = frame.subarray(start, start + length);
    const raw = new TextDecoder().decode(compression === 1 ? gunzipSync(payload) : payload);
    if (isError) {
      const code = view.getUint32(headerSize);
      let message = raw;
      try {
        const parsed = JSON.parse(raw);
        if (typeof parsed === 'string') message = parsed;
        else if (typeof parsed?.message === 'string') message = parsed.message;
      } catch {
        // Some error frames supply plain text instead of a JSON message.
      }
      return { text: '', isFinal, error: message ? 'ASR ' + code + ': ' + message : 'ASR ' + code };
    }

    const result = JSON.parse(raw)?.result;
    return { text: typeof result?.text === 'string' ? result.text : '', isFinal };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { text: '', isFinal, error: 'Invalid ASR frame: ' + message };
  }
}
