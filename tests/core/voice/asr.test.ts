import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  ASR_ENDPOINT, buildAsrHeaders, decodeAsrServerFrame, encodeAudioChunk, encodeFullClientRequest,
} from '../../../src/core/voice/asr.js';

function serverFrame(flags: number, payload: Buffer, opts: { gzip?: boolean; errorCode?: number } = {}) {
  const sideField = opts.errorCode !== undefined || Boolean(flags & 1);
  const prefix = Buffer.alloc(sideField ? 12 : 8);
  prefix.set([0x11, (opts.errorCode === undefined ? 0x90 : 0xf0) | flags, opts.gzip ? 0x11 : 0x10, 0]);
  if (opts.errorCode !== undefined) prefix.writeUInt32BE(opts.errorCode, 4);
  else if (sideField) prefix.writeInt32BE(flags & 2 ? -2 : 1, 4);
  prefix.writeUInt32BE(payload.length, sideField ? 8 : 4);
  return Buffer.concat([prefix, payload]);
}

describe('Volcengine streaming ASR frames', () => {
  it('provides the SAUC endpoint and session headers with resource defaults', () => {
    expect(ASR_ENDPOINT).toBe('wss://openspeech.bytedance.com/api/v3/sauc/bigmodel_async');
    expect(buildAsrHeaders({ appId: 'app', accessToken: 'key', connectId: 'session' })).toEqual({
      'X-Api-App-Key': 'app',
      'X-Api-Access-Key': 'key',
      'X-Api-Resource-Id': 'volc.bigasr.sauc.duration',
      'X-Api-Connect-Id': 'session',
    });
    const headers = buildAsrHeaders({ appId: 'app', accessToken: 'key', resourceId: 'custom' });
    expect(headers['X-Api-Resource-Id']).toBe('custom');
    expect(headers['X-Api-Connect-Id']).toMatch(/^[0-9a-f-]{36}$/);
    expect(buildAsrHeaders({ appId: 'app', accessToken: 'key' })['X-Api-Connect-Id'])
      .not.toBe(headers['X-Api-Connect-Id']);
  });

  it('encodes the full uncompressed JSON request with a byte length and audio options', () => {
    const frame = Buffer.from(encodeFullClientRequest());
    expect([...frame.subarray(0, 4)]).toEqual([0x11, 0x10, 0x10, 0x00]);
    expect(frame.readUInt32BE(4)).toBe(frame.length - 8);
    expect(JSON.parse(frame.subarray(8).toString())).toEqual({
      user: { uid: 'kanshan-user' },
      audio: { format: 'pcm', rate: 16000, bits: 16, channel: 1 },
      request: { model_name: 'bigmodel', enable_itn: true, enable_punc: true },
    });
    expect(JSON.parse(Buffer.from(encodeFullClientRequest({ rate: 8000, language: 'en-US' }))
      .subarray(8).toString()).audio).toMatchObject({ rate: 8000, language: 'en-US' });
  });

  it('encodes PCM and marks the final packet, even when empty', () => {
    expect([...encodeAudioChunk(Uint8Array.of(1, 2), false)])
      .toEqual([0x11, 0x20, 0, 0, 0, 0, 0, 2, 1, 2]);
    expect([...encodeAudioChunk(new Uint8Array(), true)]).toEqual([0x11, 0x22, 0, 0, 0, 0, 0, 0]);
  });

  it('decodes raw JSON with a sequence number', () => {
    const payload = Buffer.from(JSON.stringify({ result: { text: '收到' } }));
    expect(decodeAsrServerFrame(serverFrame(1, payload))).toEqual({ text: '收到', isFinal: false });
    expect(decodeAsrServerFrame(serverFrame(2, payload))).toEqual({ text: '收到', isFinal: true });
  });

  it('decompresses a final frame in a sliced buffer', () => {
    const frame = serverFrame(3, gzipSync(JSON.stringify({ result: { text: '你好' } })), { gzip: true });
    const view = Buffer.concat([Buffer.from([0xff]), frame]).subarray(1);
    expect(decodeAsrServerFrame(view)).toEqual({ text: '你好', isFinal: true });
  });

  it('returns error details for JSON and plain text server errors', () => {
    const json = serverFrame(0, Buffer.from('{"message":"bad credentials"}'), { errorCode: 45000000 });
    expect(decodeAsrServerFrame(json)).toMatchObject({ text: '', isFinal: true, error: expect.stringContaining('bad credentials') });
    const plain = serverFrame(0, Buffer.from('quota exhausted'), { errorCode: 45000001 });
    expect(decodeAsrServerFrame(plain).error).toContain('quota exhausted');
  });

  it('returns an error for malformed or truncated responses', () => {
    const valid = serverFrame(1, Buffer.from('{"result":{"text":"hi"}}'));
    for (const frame of [
      valid.subarray(0, 2),
      valid.subarray(0, -1),
      serverFrame(0, Buffer.from('{')),
      serverFrame(1, Buffer.from('not gzip'), { gzip: true }),
    ]) {
      expect(decodeAsrServerFrame(frame)).toMatchObject({ text: '', error: expect.any(String) });
    }
  });
});
