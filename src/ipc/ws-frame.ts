/** The server side of WebSocket framing used by the CDP relay: unmasking client frames and encoding replies. */

export const OPCODE = { continuation: 0, text: 0x1, close: 0x8, ping: 0x9, pong: 0xa } as const;

interface WsFrame {
  fin: boolean;
  opcode: number;
  payload: Buffer;
  /** Bytes of the input the frame took. */
  size: number;
}

export function encodeWsFrame(opcode: number, payload: Buffer): Buffer {
  const len = payload.length;
  let header: Buffer;
  if (len < 126) {
    header = Buffer.from([0x80 | opcode, len]);
  } else if (len < 65536) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

/** The payload length and the header size before the mask, or null while the extended length is incomplete. */
function frameLength(buf: Buffer): { len: number; off: number } | null {
  const len = buf[1] & 0x7f;
  if (len === 126) return buf.length < 4 ? null : { len: buf.readUInt16BE(2), off: 4 };
  if (len === 127) return buf.length < 10 ? null : { len: Number(buf.readBigUInt64BE(2)), off: 10 };
  return { len, off: 2 };
}

function unmask(buf: Buffer, off: number, len: number): Buffer {
  const payload = Buffer.allocUnsafe(len);
  const mask = buf.subarray(off, off + 4);
  const data = buf.subarray(off + 4, off + 4 + len);
  for (let i = 0; i < len; i++) payload[i] = data[i] ^ mask[i & 3];
  return payload;
}

/** The first frame in buf, or null while it is incomplete. */
export function decodeWsFrame(buf: Buffer): WsFrame | null {
  if (buf.length < 2) return null;
  const length = frameLength(buf);
  if (!length) return null;
  const { len, off } = length;
  const masked = (buf[1] & 0x80) !== 0;
  const size = off + (masked ? 4 : 0) + len;
  if (buf.length < size) return null;
  let payload: Buffer;
  if (masked) {
    payload = unmask(buf, off, len);
  } else {
    payload = Buffer.allocUnsafe(len);
    buf.copy(payload, 0, off, off + len);
  }
  return { fin: (buf[0] & 0x80) !== 0, opcode: buf[0] & 0x0f, payload, size };
}
