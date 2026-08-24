// Sound effects: everything synthesized with WebAudio, no external files.
// One shared AudioContext, created lazily on the first user gesture (initSfx
// is called from the join click). Every public call is try/catch-safe: audio
// must never crash the game.

let ctx = null;
let master = null;
let noiseBuf = null;

const MASTER_GAIN = 0.3;

let muted = false;
try { muted = localStorage.getItem('owMuted') === '1'; } catch { /* storage unavailable */ }

// volume dial (issue #16): a 0..1 factor on the master gain, remembered
let sfxVol = 1;
try {
  const v = parseFloat(localStorage.getItem('owSfxVol'));
  if (Number.isFinite(v)) sfxVol = Math.max(0, Math.min(1, v));
} catch { /* storage unavailable */ }
export function sfxVolume() { return sfxVol; }
export function setSfxVolume(v) {
  sfxVol = Math.max(0, Math.min(1, +v || 0));
  try { localStorage.setItem('owSfxVol', String(sfxVol)); } catch { }
  try { if (master) master.gain.value = muted ? 0 : MASTER_GAIN * sfxVol; } catch { }
}

export function isMuted() { return muted; }

export function setMuted(m) {
  muted = !!m;
  try { localStorage.setItem('owMuted', muted ? '1' : '0'); } catch { }
  try { if (master) master.gain.value = muted ? 0 : MASTER_GAIN * sfxVol; } catch { }
}

// Create the AudioContext. Call from a user gesture (browsers block earlier);
// safe to call repeatedly; later calls just try to resume a suspended context.
export function initSfx() {
  try {
    if (ctx) {
      if (ctx.state === 'suspended') ctx.resume().catch(() => { });
      return;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    ctx = new AC();
    master = ctx.createGain();
    master.gain.value = muted ? 0 : MASTER_GAIN * sfxVol;
    master.connect(ctx.destination);
    if (ctx.state === 'suspended') ctx.resume().catch(() => { });
  } catch { ctx = null; master = null; }
}

// ---- synth building blocks -------------------------------------------------

// Single enveloped oscillator, optional frequency sweep f0 -> f1 over dur.
function tone({ type = 'sine', f0 = 440, f1 = null, t0 = 0, dur = 0.2, vol = 0.5 }) {
  const start = ctx.currentTime + t0;
  const o = ctx.createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(Math.max(1, f0), start);
  if (f1 != null) o.frequency.exponentialRampToValueAtTime(Math.max(1, f1), start + dur);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, start);
  g.gain.linearRampToValueAtTime(vol, start + 0.012);
  g.gain.exponentialRampToValueAtTime(0.0001, start + dur);
  o.connect(g).connect(master);
  o.start(start);
  o.stop(start + dur + 0.05);
}

// Enveloped filtered noise, optional filter-frequency sweep f0 -> f1.
function noise({ t0 = 0, dur = 0.2, vol = 0.4, filter = 'bandpass', f0 = 1000, f1 = null, q = 1 }) {
  if (!noiseBuf) {
    noiseBuf = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * 0.5), ctx.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  const start = ctx.currentTime + t0;
  const src = ctx.createBufferSource();
  src.buffer = noiseBuf;
  src.loop = true;
  const f = ctx.createBiquadFilter();
  f.type = filter;
  f.Q.value = q;
  f.frequency.setValueAtTime(Math.max(1, f0), start);
  if (f1 != null) f.frequency.exponentialRampToValueAtTime(Math.max(1, f1), start + dur);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, start);
  g.gain.linearRampToValueAtTime(vol, start + 0.012);
  g.gain.exponentialRampToValueAtTime(0.0001, start + dur);
  src.connect(f).connect(g).connect(master);
  src.start(start);
  src.stop(start + dur + 0.05);
}

// ---- effects ----------------------------------------------------------------
// All short (<400 ms) except the gameover fanfare.

const FX = {
  // fireball cast: soft whoosh (bandpass noise sweeping up)
  whoosh() { noise({ dur: 0.24, vol: 0.5, filter: 'bandpass', f0: 380, f1: 2100, q: 1.3 }); },

  // projectile impact: sine drop thump + low noise burst
  boom() {
    tone({ type: 'sine', f0: 165, f1: 42, dur: 0.28, vol: 0.9 });
    noise({ dur: 0.13, vol: 0.5, filter: 'lowpass', f0: 900, f1: 130 });
  },

  // lightning beam: electric zap (fast saw drop + crackle)
  zap() {
    tone({ type: 'sawtooth', f0: 1900, f1: 210, dur: 0.14, vol: 0.32 });
    noise({ dur: 0.1, vol: 0.22, filter: 'highpass', f0: 2600, q: 0.8 });
  },

  // death: low boom + descending tone
  death() {
    tone({ type: 'sine', f0: 100, f1: 33, dur: 0.38, vol: 0.9 });
    tone({ type: 'triangle', f0: 440, f1: 88, dur: 0.34, vol: 0.35, t0: 0.02 });
  },

  // teleport / rush: rising chirp
  teleport() { tone({ type: 'sine', f0: 280, f1: 1500, dur: 0.2, vol: 0.4 }); },

  // shield reflect: metallic ping (two detuned high partials)
  reflect() {
    tone({ type: 'triangle', f0: 1320, dur: 0.18, vol: 0.3 });
    tone({ type: 'triangle', f0: 1980, dur: 0.11, vol: 0.18 });
  },

  // countdown tick (3-2-1) and round-start go
  tick() { tone({ type: 'square', f0: 660, dur: 0.07, vol: 0.22 }); },
  go() { tone({ type: 'square', f0: 990, f1: 1320, dur: 0.18, vol: 0.32 }); },

  // boomerang caught: crisp upward snap (your cooldown just halved)
  catch() { tone({ type: 'triangle', f0: 990, f1: 1480, dur: 0.09, vol: 0.3 }); },

  // you scored a kill: quick bright three-note celebration
  kill() {
    [659.25, 880, 1318.5].forEach((f, i) =>
      tone({ type: 'triangle', f0: f, dur: 0.12, vol: 0.32, t0: i * 0.06 }));
  },

  // multi-kill announcer: the streak length picks how far the arpeggio climbs,
  // so a Penta sounds unmistakably bigger than a Double without new samples
  multikill(n = 2) {
    const steps = Math.max(2, Math.min(6, Math.round(+n) || 2));
    for (let i = 0; i < steps; i++) {
      tone({ type: 'square', f0: 523.25 * 2 ** (i / 4), dur: 0.13, vol: 0.26, t0: i * 0.075 });
      tone({ type: 'triangle', f0: 1046.5 * 2 ** (i / 4), dur: 0.1, vol: 0.14, t0: i * 0.075 });
    }
    tone({ type: 'sine', f0: 120, f1: 48, dur: 0.5, vol: 0.55 });
  },

  // vampire drain: a wet upward slurp (rising body, breathy noise tail). A
  // feast starting is meant to be an event you HEAR (round 24); malady's
  // infection reuses it.
  drain() {
    tone({ type: 'sawtooth', f0: 180, f1: 520, dur: 0.26, vol: 0.3 });
    tone({ type: 'sine', f0: 90, f1: 330, dur: 0.3, vol: 0.34, t0: 0.02 });
    noise({ dur: 0.22, vol: 0.16, filter: 'bandpass', f0: 700, q: 1.4, t0: 0.05 });
  },

  // chronos refund: a short clockwork tick rewinding (two fast descending pips)
  rewind() {
    tone({ type: 'square', f0: 1480, f1: 990, dur: 0.07, vol: 0.16 });
    tone({ type: 'square', f0: 1180, f1: 780, dur: 0.07, vol: 0.13, t0: 0.06 });
  },

  // swap: two voices CROSSING (one falls while the other rises), the sound of
  // trading places. A breath of noise marks the instant they pass each other.
  swap() {
    tone({ type: 'triangle', f0: 1250, f1: 320, dur: 0.24, vol: 0.3 });
    tone({ type: 'triangle', f0: 320, f1: 1250, dur: 0.24, vol: 0.3 });
    noise({ dur: 0.1, vol: 0.14, filter: 'highpass', f0: 2500, q: 0.8, t0: 0.08 });
  },

  // gale detonation: a whoosh (filtered noise sweeping UP and out), with a short
  // low thump under it for the shove. Deliberately unlike freeze()'s glassy
  // shatter: the two elements stack, so their bursts must not sound alike.
  gust() {
    noise({ dur: 0.34, vol: 0.3, filter: 'bandpass', f0: 420, f1: 2600, q: 0.9 });
    tone({ type: 'sine', f0: 240, f1: 70, dur: 0.22, vol: 0.26 });
  },

  // anger: YOU just claimed a red mark, +0.5 fireball damage forever. Remi's
  // brief: short, low, satisfying; a Heartsteel-style "OUU". A sine bending UP
  // an octave-ish under a quiet fifth above it reads as a vowel opening, and the
  // sub under it is the weight. Two alternates are kept below because he asked
  // for options: `anger` is the shipped one, swap the name to try another
  // (window.__sfx('angerBell') plays one live in the console).
  anger() {
    tone({ type: 'sine', f0: 96, f1: 168, dur: 0.30, vol: 0.62 });        // the "ouu"
    tone({ type: 'sine', f0: 144, f1: 252, dur: 0.26, vol: 0.16, t0: 0.01 }); // fifth: body
    tone({ type: 'sine', f0: 62, f1: 62, dur: 0.34, vol: 0.30 });         // sub: weight
  },
  // alt 1: bell over a thump; brighter, more "trophy", less vowel
  angerBell() {
    tone({ type: 'sine', f0: 110, f1: 82, dur: 0.30, vol: 0.5 });
    tone({ type: 'triangle', f0: 784, dur: 0.22, vol: 0.20, t0: 0.02 });
    tone({ type: 'triangle', f0: 1174.7, dur: 0.16, vol: 0.10, t0: 0.02 });
  },
  // alt 2: deeper and slower; a growl that lands rather than pops
  angerDeep() {
    tone({ type: 'triangle', f0: 70, f1: 120, dur: 0.38, vol: 0.55 });
    tone({ type: 'sine', f0: 210, f1: 300, dur: 0.2, vol: 0.12, t0: 0.03 });
    noise({ dur: 0.16, vol: 0.08, filter: 'lowpass', f0: 400, t0: 0.02 });
  },

  // NOPE (SPELLS.statue): the golden pillar snaps up. A clean two-partial ding
  // (high, short, unmistakable, and nothing else in the mix is a pure bell).
  ding() {
    tone({ type: 'sine', f0: 2093, dur: 0.26, vol: 0.26 });
    tone({ type: 'sine', f0: 3136, dur: 0.14, vol: 0.11 });
    tone({ type: 'triangle', f0: 1046.5, dur: 0.3, vol: 0.12, t0: 0.005 });
  },

  // frost detonation: glassy shatter over a dropping chime
  freeze() {
    tone({ type: 'triangle', f0: 2300, f1: 640, dur: 0.24, vol: 0.22 });
    noise({ dur: 0.3, vol: 0.24, filter: 'highpass', f0: 3200, q: 0.7 });
  },

  // round end: short major arpeggio if I won / soft low note if I died
  victory() {
    [523.25, 659.25, 783.99, 1046.5].forEach((f, i) =>
      tone({ type: 'triangle', f0: f, dur: 0.15, vol: 0.34, t0: i * 0.08 }));
  },
  defeat() { tone({ type: 'sine', f0: 131, f1: 98, dur: 0.38, vol: 0.42 }); },

  // shop purchase: bright two-note coin click
  buy() {
    tone({ type: 'square', f0: 880, dur: 0.05, vol: 0.2 });
    tone({ type: 'square', f0: 1320, dur: 0.08, vol: 0.2, t0: 0.05 });
  },

  // gameover fanfare (the one allowed long effect, ~1.3 s)
  fanfare() {
    [392, 523.25, 659.25, 783.99].forEach((f, i) =>
      tone({ type: 'triangle', f0: f, dur: 0.2, vol: 0.3, t0: i * 0.13 }));
    [783.99, 987.77, 1174.66].forEach((f) =>
      tone({ type: 'triangle', f0: f, dur: 0.75, vol: 0.2, t0: 0.55 }));
  },
};

// Small per-effect throttle so a burst of identical events (e.g. many booms in
// one snapshot) doesn't stack into a blast.
const lastAt = {};

export function playSfx(name, ...args) {
  try {
    if (!ctx || !master || muted) return;
    const fn = FX[name];
    if (!fn) return;
    const now = performance.now();
    if (now - (lastAt[name] || 0) < 45) return;
    lastAt[name] = now;
    if (ctx.state === 'suspended') ctx.resume().catch(() => { });
    fn(...args);
  } catch { /* audio must never break the game */ }
}
