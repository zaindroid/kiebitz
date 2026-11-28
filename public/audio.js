// Recording and playing sound in the browser.
// A recording is made with MediaRecorder and then turned into a 24 kHz mono WAV, which every speech to
// text service takes, whatever container the browser recorded in.

/** Starts recording. Returns {stop(): Promise<Blob>} giving the recording as WAV. */
export async function record() {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
  const recorder = new MediaRecorder(stream), chunks = [];
  recorder.addEventListener("dataavailable", (event) => { if (event.data.size) chunks.push(event.data); });
  recorder.start();
  return {
    stop: () => new Promise((done, fail) => {
      recorder.addEventListener("stop", async () => {
        stream.getTracks().forEach((track) => track.stop());
        try { done(await toWav(new Blob(chunks, { type: recorder.mimeType }))); } catch (error) { fail(error); }
      }, { once: true });
      recorder.stop();
    }),
  };
}

/** Any audio the browser can decode -> WAV, 16-bit, mono, 24 kHz. */
export async function toWav(blob, rate = 24000) {
  const context = new (window.AudioContext || window.webkitAudioContext)();
  let decoded;
  try { decoded = await context.decodeAudioData(await blob.arrayBuffer()); } finally { context.close(); }
  const offline = new OfflineAudioContext(1, Math.max(1, Math.ceil(decoded.duration * rate)), rate);
  const source = offline.createBufferSource();
  source.buffer = decoded;
  source.connect(offline.destination);
  source.start();
  return wavOf((await offline.startRendering()).getChannelData(0), rate);
}

/** Float samples -> a WAV blob. */
export function wavOf(samples, rate) {
  const view = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const text = (at, s) => { for (let i = 0; i < s.length; i++) view.setUint8(at + i, s.charCodeAt(i)); };
  text(0, "RIFF"); view.setUint32(4, 36 + samples.length * 2, true); text(8, "WAVE"); text(12, "fmt ");
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true); view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  text(36, "data"); view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) { const s = Math.max(-1, Math.min(1, samples[i])); view.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true); }
  return new Blob([view], { type: "audio/wav" });
}

let playing = null;
/** Plays a sound blob. A sound that is still playing is stopped first. */
export function play(blob) {
  stopPlaying();
  const url = URL.createObjectURL(blob), audio = new Audio(url);
  playing = audio;
  return new Promise((done) => {
    const end = () => { URL.revokeObjectURL(url); if (playing === audio) playing = null; done(); };
    audio.addEventListener("ended", end, { once: true });
    audio.addEventListener("error", end, { once: true });
    audio.play().catch(end);
  });
}
export function stopPlaying() { if (playing) { playing.pause(); playing.dispatchEvent(new Event("ended")); } if (window.speechSynthesis) window.speechSynthesis.cancel(); }
