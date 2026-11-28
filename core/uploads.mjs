// What an upload really is, read from its first bytes. The client's file name and content type are
// never trusted: the name is not used at all, and the type only has to agree with what the bytes say.

export const LIMITS = { photo: 12 * 1024 * 1024, audio: 25 * 1024 * 1024, text: 2 * 1024 * 1024 };

const starts = (buf, bytes, at = 0) => buf.length >= at + bytes.length && bytes.every((b, i) => buf[at + i] === b);
const ascii = (buf, at, len) => buf.subarray(at, at + len).toString("latin1");

/** {kind: "photo"|"audio", mime, ext} or null. */
export function sniff(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (starts(buf, [0xff, 0xd8, 0xff])) return { kind: "photo", mime: "image/jpeg", ext: "jpg" };
  if (starts(buf, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return { kind: "photo", mime: "image/png", ext: "png" };
  if (ascii(buf, 0, 4) === "RIFF" && ascii(buf, 8, 4) === "WEBP") return { kind: "photo", mime: "image/webp", ext: "webp" };
  if (ascii(buf, 0, 4) === "RIFF" && ascii(buf, 8, 4) === "WAVE") return { kind: "audio", mime: "audio/wav", ext: "wav" };
  if (starts(buf, [0x1a, 0x45, 0xdf, 0xa3])) return { kind: "audio", mime: "audio/webm", ext: "webm" };
  if (ascii(buf, 0, 4) === "OggS") return { kind: "audio", mime: "audio/ogg", ext: "ogg" };
  if (ascii(buf, 4, 4) === "ftyp") return { kind: "audio", mime: "audio/mp4", ext: "m4a" };
  if (ascii(buf, 0, 3) === "ID3" || (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0)) return { kind: "audio", mime: "audio/mpeg", ext: "mp3" };
  return null;
}

/** Throws an error with a plain message and a status when the upload is not what the route takes. */
export function checkUpload(buf, kind) {
  const fail = (status, message) => Object.assign(new Error(message), { status, plain: true });
  if (!buf?.length) throw fail(400, "The upload is empty.");
  if (buf.length > LIMITS[kind]) throw fail(413, `The file is too large. The limit is ${LIMITS[kind] / 1024 / 1024} MB.`);
  if (kind === "text") {
    if (buf.includes(0)) throw fail(415, "This is not a text file.");
    return { kind: "text", mime: "text/plain", ext: "txt" };
  }
  const found = sniff(buf);
  if (!found || found.kind !== kind) throw fail(415, kind === "photo" ? "Only JPEG, PNG or WebP photos are taken." : "Only WebM, Ogg, WAV, MP3 or M4A audio is taken.");
  return found;
}
