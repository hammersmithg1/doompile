import {
  BufferSource,
  BufferTarget,
  EncodedAudioPacketSource,
  EncodedPacketSink,
  Input,
  Mp4OutputFormat,
  OGG,
  Output,
} from "mediabunny";

const invalid = () => new Error("Голосовое сообщение повреждено или формат не поддерживается.");
const maxSeconds = 30 * 60;
const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index << 24;
  for (let bit = 0; bit < 8; bit++) value = (value << 1) ^ (value < 0 ? 0x04c11db7 : 0);
  return value;
});

// Require one complete, sequential stream. A demuxer can recover playable
// packets even when the tail of a recording was lost. Don't silently import
// those as a complete message. RFC 3533 §6 and RFC 7845 §4.
function checkStream(bytes: Uint8Array) {
  if (bytes.length < 47 || bytes.length > 12 * 1024 * 1024) throw invalid();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const serial = view.getUint32(14, true);
  let page = 0,
    offset = 0;
  while (offset + 27 <= bytes.length) {
    const flags = bytes[offset + 5];
    if (
      view.getUint32(offset) !== 0x4f676753 ||
      bytes[offset + 4] !== 0 ||
      view.getUint32(offset + 14, true) !== serial ||
      view.getUint32(offset + 18, true) !== page ||
      (page === 0) !== Boolean(flags & 2) ||
      flags > 7 ||
      ++page > 90000
    )
      throw invalid();
    const lacingEnd = offset + 27 + bytes[offset + 26];
    let end = lacingEnd;
    if (end > bytes.length) throw invalid();
    for (let pos = offset + 27; pos < lacingEnd; pos++) end += bytes[pos];
    if (end > bytes.length) throw invalid();
    let crc = 0;
    for (let pos = offset; pos < end; pos++) {
      const value = pos >= offset + 22 && pos < offset + 26 ? 0 : bytes[pos];
      crc = (crc << 8) ^ crcTable[(crc >>> 24) ^ value];
    }
    if (crc >>> 0 !== view.getUint32(offset + 22, true)) throw invalid();
    if (flags & 4) {
      if (end !== bytes.length) throw invalid();
      return;
    }
    offset = end;
  }
  throw invalid();
}

/** Wrap Opus in the same MP4 container as the browser recorder. Never decode,
 * send, retain tags from the original file, or depend on a browser Ogg codec. */
export async function telegramVoice(bytes: Uint8Array) {
  checkStream(bytes);
  const input = new Input({ formats: [OGG], source: new BufferSource(bytes) });
  try {
    const tracks = await input.getTracks();
    const track = tracks[0];
    if (tracks.length !== 1 || !track?.isAudioTrack() || (await track.getCodec()) !== "opus") throw invalid();
    const decoderConfig = await track.getDecoderConfig();
    if (
      !decoderConfig ||
      decoderConfig.sampleRate !== 48000 ||
      ![1, 2].includes(decoderConfig.numberOfChannels)
    )
      throw invalid();
    const target = new BufferTarget();
    const output = new Output({ format: new Mp4OutputFormat({ fastStart: "in-memory" }), target });
    const audio = new EncodedAudioPacketSource("opus");
    // Make retries on a second device byte-identical for immutable media.
    output.setMetadataTags({ creationTime: null });
    output.addAudioTrack(audio);
    await output.start();
    let count = 0,
      end = 0,
      previous = -Infinity;
    try {
      for await (const packet of new EncodedPacketSink(track).packets()) {
        end = packet.timestamp + packet.duration;
        if (
          !(packet.duration > 0 && packet.duration <= 0.121) ||
          !Number.isFinite(end) ||
          packet.timestamp < -1.5 ||
          packet.timestamp < previous ||
          end > maxSeconds + 0.12 ||
          count >= 180000 ||
          !packet.data.length ||
          packet.data.length > 61440
        )
          throw invalid();
        previous = packet.timestamp;
        await audio.add(packet, count === 0 ? { decoderConfig } : undefined);
        if (++count % 1024 === 0) await new Promise((resolve) => setTimeout(resolve, 0));
      }
      if (!count || end <= 0) throw invalid();
      audio.close();
      await output.finalize();
    } catch (error) {
      await output.cancel().catch(() => undefined);
      throw error;
    }
    if (!target.buffer?.byteLength || target.buffer.byteLength > 16 * 1024 * 1024) throw invalid();
    return { bytes: target.buffer, durationMs: Math.max(1, Math.round(end * 1000)) };
  } finally {
    input.dispose();
  }
}
