// Decode at 16 kHz for whisper.cpp and gateway STT. Keep media in memory and
// use a mono PCM WAV on both paths, regardless of the WebView's capture codec.
const sampleRate = 16_000;
export const recordingSeconds = 120;

export async function wavBase64(recording: Blob) {
  if (!recording.size) throw new Error('No audio captured.');
  const decoder = new OfflineAudioContext(1, 1, sampleRate);
  const audio = await decoder.decodeAudioData(await recording.arrayBuffer());
  const length = Math.min(audio.length, sampleRate * recordingSeconds);
  const dataSize = 2 * length;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  const label = (at: number, text: string) => {
    for (let i = 0; i < text.length; i++) view.setUint8(at + i, text.charCodeAt(i));
  };
  const u16 = (offset: number, n: number) => view.setUint16(offset, n, true);
  const u32 = (offset: number, n: number) => view.setUint32(offset, n, true);
  label(0, 'RIFF');
  u32(4, dataSize + 36);
  label(8, 'WAVEfmt ');
  u32(16, 16);
  u16(20, 1);
  u16(22, 1);
  u32(24, sampleRate);
  u32(28, sampleRate * 2);
  u16(32, 2);
  u16(34, 16);
  label(36, 'data');
  u32(40, dataSize);
  const channels = Array.from({ length: audio.numberOfChannels }, (_, i) => audio.getChannelData(i));
  for (let i = 0; i < length; i++) {
    let sum = 0;
    for (const channel of channels) sum += channel[i];
    const sample = Math.max(-1, Math.min(1, sum / channels.length));
    view.setInt16(44 + 2 * i, Math.round(sample < 0 ? sample * 32768 : sample * 32767), true);
  }
  const bytes = new Uint8Array(buffer);
  const parts = [];
  for (let i = 0; i < bytes.length; i += 16384) {
    parts.push(String.fromCharCode(...bytes.subarray(i, i + 16384)));
  }
  return btoa(parts.join(''));
}
