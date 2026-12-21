// js/audio.js
// Dust Valley audio backend. Every sound is synthesized with the Web Audio
// API, so the game keeps its no-asset setup.
//
// - One engine voice per car type, driven by speed/throttle each frame.
//   The main oscillator is a PeriodicWave built from per-car harmonic
//   tables (additive synthesis), not a raw saw/square.
// - Pink noise (not white) for engine/boost/crash textures — it reads as
//   grit and rumble instead of radio static.
// - Layered crash: bright impact crack, pink-noise crunch, body thud and an
//   inharmonic clank bank (non-integer partial ratios, per-hit detune),
//   scaled by impact and positioned in stereo for nearby crashes.
// - §13 ability one-shots: rumble (CHARGE), shimmer (SILK RIDE), crack
//   (CANNON fire), boom (CANNON blast) — all take {pan, volume} so remote
//   playback reuses the crash panning maths.
// - Small procedural convolution reverb (generated impulse response) adds
//   a touch of desert air to everything.
// - 2P mode pans each engine over its own half of the split screen.
// - M mutes; the choice is remembered in localStorage.

const DustAudio = (() => {
  const STORAGE_KEY = 'dv_muted';
  const VOLUME_KEY = 'dv_volume';
  const MASTER_LEVEL = 0.72;
  const VOLUME_STEP = 0.1;

  // DANCE (§14) disco loop constants
  const MUSIC_BPM = 124;
  const MUSIC_BUS_LEVEL = 0.42;   // musicBus gain while the party is up
  const MUSIC_LOOKAHEAD_MS = 25;  // scheduler wake interval
  const MUSIC_AHEAD_S = 0.14;     // how far ahead of the clock to schedule

  const PROFILES = {
    car_comet: {
      name: 'Comet',
      idle: 66, redline: 315,
      waveA: 'sawtooth', waveB: 'square', ratioB: 2.0, mixB: 0.16, detune: 6,
      ratioSub: 0.5, mixSub: 0.0,
      filterMin: 560, filterMax: 3400, filterQ: 5,
      gainIdle: 0.036, gainRev: 0.085, gainThrottle: 0.030,
      noiseIdle: 0.003, noiseFull: 0.048,
      noiseFilterMin: 900, noiseFilterMax: 3900,
      lfoRate: 0, lfoDepth: 0,
      // additive voice: 16 harmonics, gentle rolloff, resonant bump at h4
      wave: { count: 16, rolloff: 1.25, peak: 4, peakGain: 1.5 },
      crash: { thudHi: 138, thudLo: 46, filterHi: 4300, filterLo: 430, clank: 2600, length: 0.30 },
    },
    car_boulder: {
      name: 'Boulder',
      idle: 30, redline: 155,
      waveA: 'square', waveB: 'sawtooth', ratioB: 0.5, mixB: 0.24, detune: 12,
      ratioSub: 0.5, mixSub: 0.45,
      filterMin: 240, filterMax: 1150, filterQ: 7,
      gainIdle: 0.060, gainRev: 0.078, gainThrottle: 0.035,
      noiseIdle: 0.016, noiseFull: 0.075,
      noiseFilterMin: 300, noiseFilterMax: 1200,
      lfoRate: 9, lfoDepth: 0.014,
      // thick and lopey: few harmonics, steep rolloff, bump at h2
      wave: { count: 9, rolloff: 1.9, peak: 2, peakGain: 1.4 },
      crash: { thudHi: 96, thudLo: 32, filterHi: 1900, filterLo: 220, clank: 1200, length: 0.37 },
    },
    car_mosey: {
      name: 'Mosey',
      idle: 48, redline: 220,
      waveA: 'triangle', waveB: 'sine', ratioB: 2.0, mixB: 0.22, detune: 4,
      ratioSub: 0.5, mixSub: 0.12,
      filterMin: 520, filterMax: 2450, filterQ: 4,
      gainIdle: 0.032, gainRev: 0.062, gainThrottle: 0.026,
      noiseIdle: 0.002, noiseFull: 0.026,
      noiseFilterMin: 700, noiseFilterMax: 2600,
      lfoRate: 0, lfoDepth: 0,
      // smooth and rounded: medium harmonic stack
      wave: { count: 12, rolloff: 1.5, peak: 3, peakGain: 1.45 },
      crash: { thudHi: 122, thudLo: 42, filterHi: 3100, filterLo: 340, clank: 2000, length: 0.28 },
    },
    car_ridge: {
      name: 'Ridge',
      idle: 40, redline: 245,
      waveA: 'sawtooth', waveB: 'square', ratioB: 0.5, mixB: 0.22, detune: 9,
      ratioSub: 0.5, mixSub: 0.18,
      filterMin: 380, filterMax: 1950, filterQ: 8,
      gainIdle: 0.044, gainRev: 0.080, gainThrottle: 0.034,
      noiseIdle: 0.012, noiseFull: 0.095,
      noiseFilterMin: 500, noiseFilterMax: 2300,
      lfoRate: 12, lfoDepth: 0.008,
      // rugged jeep: mid stack with a low-end bump
      wave: { count: 10, rolloff: 1.6, peak: 2, peakGain: 1.5 },
      crash: { thudHi: 112, thudLo: 38, filterHi: 2700, filterLo: 300, clank: 1500, length: 0.34 },
    },
    car_sparkle: {
      name: 'Sparkle',
      idle: 72, redline: 330,
      waveA: 'sawtooth', waveB: 'square', ratioB: 2.0, mixB: 0.14, detune: 5,
      ratioSub: 0.5, mixSub: 0.05,
      filterMin: 620, filterMax: 3800, filterQ: 4.5,
      gainIdle: 0.034, gainRev: 0.082, gainThrottle: 0.029,
      noiseIdle: 0.004, noiseFull: 0.044,
      noiseFilterMin: 1000, noiseFilterMax: 4200,
      lfoRate: 0, lfoDepth: 0,
      // bright and light: clean stack, resonant bump up at h5
      wave: { count: 16, rolloff: 1.3, peak: 5, peakGain: 1.4 },
      crash: { thudHi: 150, thudLo: 50, filterHi: 4600, filterLo: 480, clank: 2900, length: 0.27 },
    },
    car_blaze: {
      name: 'Blaze',
      idle: 36, redline: 365,
      waveA: 'sawtooth', waveB: 'square', ratioB: 0.5, mixB: 0.28, detune: 14,
      ratioSub: 0.5, mixSub: 0.5,
      filterMin: 300, filterMax: 3300, filterQ: 8,
      gainIdle: 0.070, gainRev: 0.095, gainThrottle: 0.045,
      noiseIdle: 0.020, noiseFull: 0.115,
      noiseFilterMin: 350, noiseFilterMax: 3600,
      lfoRate: 7, lfoDepth: 0.020,
      // loose and loud: big-displacement lope with a hard bump at h2 and raw
      // exhaust noise — the loudest idle on the roster
      wave: { count: 10, rolloff: 1.8, peak: 2, peakGain: 1.55 },
      crash: { thudHi: 100, thudLo: 34, filterHi: 2100, filterLo: 230, clank: 1300, length: 0.36 },
    },
  };

  let ctx = null;
  let master = null;
  let sfxBus = null;
  let engineBus = null;
  let convolver = null;
  const voices = []; // one engine voice per local seat; seat 2 built on demand
  const carKeys = ['car_comet'];
  let whiteNoise = null;
  let pinkNoise = null;
  const waveCache = new Map(); // profile object -> PeriodicWave
  let muted = false;
  let volumeLevel = 1;
  let engineWanted = false;
  const lastCrashAt = new Map(); // car key -> last crash time (per-car limiter)

  // ---- DANCE (§14): procedural disco loop ---------------------------------
  // A look-ahead scheduler steps a 16th-note grid a little ahead of the audio
  // clock, so timing stays sample-accurate even when the main thread hitches.
  // Everything hangs off musicBus -> compressor -> master, so mute/volume apply
  // and the tab-hidden duck below can fade the whole loop from one gain.
  let compNode = null;          // shared compressor (musicBus joins the bus)
  let musicBus = null;          // disco loop gain bus
  let musicTimer = null;        // setInterval handle for the scheduler
  let musicPlaying = false;
  let musicStep = 0;            // 16th-note step within the 4-bar loop (0..63)
  let musicNextTime = 0;        // ctx time the next step lands on
  let musicLfo = null;          // filter-wobble LFO (one per running loop)
  let musicLfoGain = null;

  const clamp = (value, low, high) => (value < low ? low : value > high ? high : value);

  function normalizeKey(key) {
    if (typeof key === 'string' && key.startsWith('ai_')) {
      // traffic-scheme variants (ai_comet_soot; world.js AI_SCHEME_KEYS)
      // resolve onto the model's canonical key before the car_ mapping
      return 'car_' + (AI_SCHEME_VARIANT_TO_BASE[key] || key).slice(3);
    }
    return key;
  }

  function readMuted() {
    try {
      return localStorage.getItem(STORAGE_KEY) === '1';
    } catch {
      return false;
    }
  }

  function writeMuted(value) {
    try {
      localStorage.setItem(STORAGE_KEY, value ? '1' : '0');
    } catch {
      /* private mode */
    }
  }

  function readVolume() {
    try {
      const value = parseFloat(localStorage.getItem(VOLUME_KEY));
      if (Number.isFinite(value)) return clamp(value, 0, 1);
    } catch {
      /* private mode */
    }
    return 1;
  }

  function writeVolume(value) {
    try {
      localStorage.setItem(VOLUME_KEY, String(value));
    } catch {
      /* private mode */
    }
  }

  function masterGain() {
    return muted ? 0 : MASTER_LEVEL * volumeLevel;
  }

  function applyMasterVolume(timeConstant) {
    if (!master || !ctx) return;
    glide(master.gain, masterGain(), timeConstant || 0.05);
  }

  function normalizeBuffer(data, frames) {
    let peak = 0;
    for (let i = 0; i < frames; i++) {
      const v = Math.abs(data[i]);
      if (v > peak) peak = v;
    }
    if (peak > 0) for (let i = 0; i < frames; i++) data[i] /= peak;
  }

  function makeNoiseBuffer(audio, seconds) {
    const frames = Math.max(1, Math.floor(audio.sampleRate * seconds));
    const buffer = audio.createBuffer(1, frames, audio.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < frames; i++) data[i] = Math.random() * 2 - 1;
    return buffer;
  }

  // pink noise (Paul Kellet's economical filter): -3 dB/octave tilt, so it
  // reads as engine grit and rumble instead of the harsh static of white
  function makePinkBuffer(audio, seconds) {
    const frames = Math.max(1, Math.floor(audio.sampleRate * seconds));
    const buffer = audio.createBuffer(1, frames, audio.sampleRate);
    const data = buffer.getChannelData(0);
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (let i = 0; i < frames; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.98745 * b2 + white * 0.1538520;
      b3 = 0.95021 * b3 + white * 0.3294216;
      b4 = 0.84657 * b4 + white * 0.5683182;
      b5 = -0.76168 * b5 - white * 0.0014070;
      data[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.11;
      b6 = white * 0.115926;
    }
    normalizeBuffer(data, frames);
    return buffer;
  }

  // generated stereo impulse response for the convolution reverb: dark,
  // fast-decaying noise — a hint of desert air, not a cathedral
  function makeImpulse(audio, seconds, decay) {
    const frames = Math.max(1, Math.floor(audio.sampleRate * seconds));
    const buffer = audio.createBuffer(2, frames, audio.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const data = buffer.getChannelData(ch);
      let lp = 0;
      for (let i = 0; i < frames; i++) {
        const x = Math.random() * 2 - 1;
        lp += (x - lp) * 0.35; // one-pole lowpass ~3.3 kHz: dusty tail
        data[i] = lp * Math.pow(1 - i / frames, decay);
      }
    }
    return buffer;
  }

  // soft-clip curve for the afterburner's gentle saturation
  function makeDistortionCurve(amount) {
    const n = 256;
    const curve = new Float32Array(n);
    const deg = Math.PI / 180;
    for (let i = 0; i < n; i++) {
      const x = (i * 2) / n - 1;
      curve[i] = ((3 + amount) * x * 20 * deg) / (Math.PI + amount * Math.abs(x));
    }
    return curve;
  }

  // per-car additive waveform: harmonic amplitudes 1/k^rolloff with an
  // optional resonant bump, normalized to the same peak as other oscillators
  function getWave(audio, profile) {
    if (!audio || !profile) return null;
    let wave = waveCache.get(profile);
    if (wave) return wave;
    const cfg = profile.wave || { count: 12, rolloff: 1.5 };
    const n = cfg.count || 12;
    const real = new Float32Array(n + 1);
    const imag = new Float32Array(n + 1);
    for (let k = 1; k <= n; k++) {
      let amp = 1 / Math.pow(k, cfg.rolloff || 1.5);
      if (cfg.peak && k === cfg.peak) amp *= cfg.peakGain || 1.5;
      imag[k] = amp;
    }
    wave = audio.createPeriodicWave(real, imag, { disableNormalization: false });
    waveCache.set(profile, wave);
    return wave;
  }

  function ensureContext() {
    if (ctx) return ctx;
    const AudioCtor = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtor) return null;
    try {
      ctx = new AudioCtor();
    } catch {
      return null;
    }

    const compressor = ctx.createDynamicsCompressor();
    compNode = compressor;   // kept so the dance music bus can join the mix
    compressor.threshold.value = -14;
    compressor.knee.value = 22;
    compressor.ratio.value = 6;
    compressor.attack.value = 0.004;
    compressor.release.value = 0.24;

    master = ctx.createGain();
    master.gain.value = masterGain();

    sfxBus = ctx.createGain();
    sfxBus.gain.value = 0.9;

    engineBus = ctx.createGain();
    engineBus.gain.value = 0;

    engineBus.connect(compressor);
    sfxBus.connect(compressor);
    compressor.connect(master);
    master.connect(ctx.destination);

    // tiny procedural room: both buses feed a generated impulse response at
    // low send levels, so dry synth hits pick up a hint of desert air
    convolver = ctx.createConvolver();
    convolver.buffer = makeImpulse(ctx, 0.55, 2.6);
    const sfxSend = ctx.createGain();
    sfxSend.gain.value = 0.16;
    const engineSend = ctx.createGain();
    engineSend.gain.value = 0.05;
    sfxBus.connect(sfxSend);
    engineBus.connect(engineSend);
    sfxSend.connect(convolver);
    engineSend.connect(convolver);
    convolver.connect(master);

    whiteNoise = makeNoiseBuffer(ctx, 1);
    pinkNoise = makePinkBuffer(ctx, 1);
    return ctx;
  }

  function glide(param, value, timeConstant) {
    if (!ctx) return;
    param.setTargetAtTime(value, ctx.currentTime, timeConstant || 0.07);
  }

  function applyProfile(voice, key) {
    if (!voice) return;
    const profile = PROFILES[key] || PROFILES.car_comet;
    if (voice.profileKey === key) return;
    voice.profileKey = key;
    voice.profile = profile;
    // additive harmonic stack per car; falls back to the legacy waveform
    const wave = getWave(ctx, profile);
    if (wave) voice.oscA.setPeriodicWave(wave);
    else voice.oscA.type = profile.waveA;
    voice.oscB.type = profile.waveB;
    voice.oscB.detune.value = profile.detune;
    voice.gainB.gain.value = profile.mixB;
    voice.gainSub.gain.value = profile.mixSub;
    voice.filter.Q.value = profile.filterQ;
    voice.lfo.frequency.value = profile.lfoRate || 0.01;
    voice.lfoDepth.gain.value = profile.lfoDepth;
  }

  function buildVoice(audio) {
    const oscA = audio.createOscillator();
    const oscB = audio.createOscillator();
    const oscSub = audio.createOscillator();

    const gainA = audio.createGain();
    gainA.gain.value = 1;
    const gainB = audio.createGain();
    const gainSub = audio.createGain();

    const mix = audio.createGain();
    mix.gain.value = 0.9;

    const filter = audio.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 800;
    filter.Q.value = 5;

    const engineGain = audio.createGain();
    engineGain.gain.value = 0;

    const noiseSrc = audio.createBufferSource();
    noiseSrc.buffer = pinkNoise || makePinkBuffer(audio, 1);
    noiseSrc.loop = true;
    const noiseFilter = audio.createBiquadFilter();
    noiseFilter.type = 'bandpass';
    noiseFilter.frequency.value = 900;
    noiseFilter.Q.value = 0.7;
    const noiseGain = audio.createGain();
    noiseGain.gain.value = 0;

    // diesel / off-road lump: a slow tremolo on the engine gain
    const lfo = audio.createOscillator();
    lfo.type = 'sine';
    lfo.frequency.value = 8;
    const lfoDepth = audio.createGain();
    lfoDepth.gain.value = 0;

    // per-seat output stage: everything this voice makes (engine, after-
    // burner noise, whine) flows through here before hitting the shared bus,
    // so 2P mode can duck each seat without touching the mix elsewhere.
    // The panner lets 2P place each engine over its own half of the screen.
    const out = audio.createGain();
    out.gain.value = 1;
    const panner = audio.createStereoPanner ? audio.createStereoPanner() : null;
    if (panner) {
      out.connect(panner);
      panner.connect(engineBus);
    } else {
      out.connect(engineBus);
    }

    oscA.connect(gainA);
    gainA.connect(mix);
    oscB.connect(gainB);
    gainB.connect(mix);
    oscSub.connect(gainSub);
    gainSub.connect(mix);
    mix.connect(filter);
    filter.connect(engineGain);
    engineGain.connect(out);

    noiseSrc.connect(noiseFilter);
    noiseFilter.connect(noiseGain);
    noiseGain.connect(engineGain);

    lfo.connect(lfoDepth);
    lfoDepth.connect(engineGain.gain);

    // afterburner: roaring noise layer for the boost, gated on its own gain
    const abSrc = audio.createBufferSource();
    abSrc.buffer = pinkNoise || makePinkBuffer(audio, 1);
    abSrc.loop = true;
    const abFilter = audio.createBiquadFilter();
    abFilter.type = 'bandpass';
    abFilter.frequency.value = 2000;
    abFilter.Q.value = 0.6;
    const abGain = audio.createGain();
    abGain.gain.value = 0;

    // gentle soft-clip so the boost roar turns gritty at full tilt
    const abShaper = audio.createWaveShaper();
    abShaper.curve = makeDistortionCurve(12);
    abShaper.oversample = '2x';

    abSrc.connect(abFilter);
    abFilter.connect(abShaper);
    abShaper.connect(abGain);
    abGain.connect(out);

    // rocket whine: a detuned sawtooth under the boost noise
    const whineOsc = audio.createOscillator();
    whineOsc.type = 'sawtooth';
    whineOsc.frequency.value = 200;
    const whineFilter = audio.createBiquadFilter();
    whineFilter.type = 'bandpass';
    whineFilter.frequency.value = 900;
    whineFilter.Q.value = 1.2;
    const whineGain = audio.createGain();
    whineGain.gain.value = 0;

    whineOsc.connect(whineFilter);
    whineFilter.connect(whineGain);
    whineGain.connect(out);

    oscA.start();
    oscB.start();
    oscSub.start();
    noiseSrc.start();
    lfo.start();
    abSrc.start();
    whineOsc.start();

    return {
      oscA, oscB, oscSub,
      gainA, gainB, gainSub,
      mix, filter, engineGain,
      noiseSrc, noiseFilter, noiseGain,
      lfo, lfoDepth,
      abSrc, abFilter, abShaper, abGain,
      whineOsc, whineFilter, whineGain,
      out, panner,
      abWhooshUntil: 0,
      wasBoosting: false,
      profileKey: null,
      profile: null,
    };
  }

  function getVoice(seat) {
    const audio = ensureContext();
    if (!audio) return null;
    const s = seat || 0;
    while (voices.length <= s) voices.push(buildVoice(audio));
    return voices[s];
  }

  function unlock() {
    const audio = ensureContext();
    if (!audio) return;
    if (audio.state === 'suspended') audio.resume().catch(() => {});
  }

  function startEngine(seat) {
    const voice = getVoice(seat);
    if (!voice) return;
    const audio = ctx;
    if (audio.state === 'suspended') audio.resume().catch(() => {});
    engineWanted = true;
    applyProfile(voice, carKeys[seat || 0] || 'car_comet');
    glide(engineBus.gain, document.hidden ? 0 : 1, 0.14);
  }

  function stopEngine() {
    engineWanted = false;
    if (engineBus) glide(engineBus.gain, 0, 0.11);
  }

  // how many seats share the engine mix; 2P ducks each voice so the pair
  // doesn't stack into clipping, and pans each engine over its own half of
  // the split screen (seat 0 left, seat 1 right)
  function configure(seats) {
    const n = seats === 2 ? 2 : 1;
    const level = n === 2 ? 0.6 : 1;
    for (let i = 0; i < voices.length; i++) {
      const voice = voices[i];
      if (!voice) continue;
      if (voice.out) glide(voice.out.gain, level, 0.08);
      if (!voice.panner) continue;
      const pan = n === 2 && i < 2 ? (i === 0 ? -0.35 : 0.35) : 0;
      glide(voice.panner.pan, pan, 0.1);
    }
  }

  function setCar(key, seat) {
    if (!key) return;
    const s = seat || 0;
    while (carKeys.length <= s) carKeys.push('car_comet');
    const normalized = normalizeKey(key);
    carKeys[s] = PROFILES[normalized] ? normalized : 'car_comet';
    if (voices[s]) applyProfile(voices[s], carKeys[s]);
  }

  function setMuted(value) {
    muted = !!value;
    writeMuted(muted);
    applyMasterVolume(0.08);
    return muted;
  }

  function toggleMute() {
    return setMuted(!muted);
  }

  function setVolume(value) {
    volumeLevel = clamp(Math.round(Number(value) * 100) / 100, 0, 1);
    writeVolume(volumeLevel);
    applyMasterVolume(0.04);
    return volumeLevel;
  }

  function changeVolume(delta) {
    return setVolume(volumeLevel + (Number(delta) || 0));
  }

  function updateEngine(seat, opts) {
    if (!ctx || !voices[seat || 0]) {
      if (opts && opts.active) startEngine(seat);
      return;
    }
    const voice = voices[seat || 0];
    const options = opts || {};
    const requested = normalizeKey(options.carKey);
    const fallback = carKeys[seat || 0] || 'car_comet';
    const key = requested && PROFILES[requested] ? requested : fallback;
    if (key !== carKeys[seat || 0]) carKeys[seat || 0] = key;
    applyProfile(voice, key);

    const profile = PROFILES[key] || PROFILES.car_comet;
    const maxSpeed = Math.max(60, Number(options.maxSpeed) || 300);
    const speed = Math.abs(Number(options.speed) || 0);
    const ratio = Math.min(1, speed / maxSpeed);
    const throttle = Number(options.throttle) || 0;
    const forward = throttle > 0;
    const load = forward ? 1 : 0;
    // revs are speed-dominated: the throttle barely moves the needle, so the
    // engine note stays consistent when you ease off the gas
    const rev = clamp(Math.pow(ratio, 0.72) * 0.96 + load * 0.04, 0, 1);
    const fuel = Number.isFinite(options.fuel) ? options.fuel : 1;
    const damage = clamp(Number(options.damage) || 0, 0, 1);
    const sand = options.terrain === 'sand';
    const boost = !!options.boost;

    // Coasting (no forward input) keeps a quieter voice, fading out by ~10 MPH.
    // Game speed units map to MPH at 0.35, so 29 units is roughly 10 MPH.
    const COAST_FLOOR = 29;
    const COAST_FADE = 26;
    const coast = forward ? 0 : clamp((speed - COAST_FLOOR) / COAST_FADE, 0, 1);

    const now = ctx.currentTime;
    // slow pitch wander so the engine doesn't sound like a pure tone
    const wander = 1 + Math.sin(now * 0.9) * 0.011 + Math.sin(now * 2.3 + 1.7) * 0.006;
    const pitch = (profile.idle + (profile.redline - profile.idle) * Math.pow(rev, 0.82))
      * wander * (boost ? 1.15 : 1);

    voice.oscA.frequency.setTargetAtTime(pitch, now, 0.055);
    voice.oscB.frequency.setTargetAtTime(pitch * profile.ratioB, now, 0.055);
    voice.oscSub.frequency.setTargetAtTime(pitch * profile.ratioSub, now, 0.06);

    // throttle adds only a little volume — cruising should sound much the
    // same whether the pedal is mashed or feathered
    const driveLevel = profile.gainIdle + profile.gainRev * rev +
      profile.gainThrottle * load * 0.45;
    const coastLevel = (profile.gainIdle * 0.5 + profile.gainRev * rev * 0.42) * coast;
    let level = forward ? driveLevel : coastLevel;
    if (fuel <= 0) level *= 0.35;
    if (sand) level *= 1.08;
    if (boost) level *= 1.15;
    voice.engineGain.gain.setTargetAtTime(level, now, forward ? 0.07 : 0.045);

    const cutoff = profile.filterMin + (profile.filterMax - profile.filterMin) * rev +
      load * 70 + (sand ? 180 : 0);
    voice.filter.frequency.setTargetAtTime(Math.max(120, cutoff), now, 0.07);

    const noise = profile.noiseIdle + (profile.noiseFull - profile.noiseIdle) * rev +
      (sand ? 0.025 : 0) + damage * 0.02 + load * 0.005;
    voice.noiseGain.gain.setTargetAtTime(Math.min(0.14, noise), now, 0.08);

    const noiseCutoff = profile.noiseFilterMin +
      (profile.noiseFilterMax - profile.noiseFilterMin) * rev + (sand ? 260 : 0);
    voice.noiseFilter.frequency.setTargetAtTime(noiseCutoff, now, 0.08);

    voice.lfoDepth.gain.setTargetAtTime(
      forward ? profile.lfoDepth * (0.5 + rev * 0.9) : 0,
      now,
      0.05
    );

    // afterburner: louder sustain plus a rising whoosh the instant the
    // boost engages (fast sweep up, then settle back to the sustain band)
    if (boost && !voice.wasBoosting) {
      voice.abFilter.frequency.cancelScheduledValues(now);
      voice.abFilter.frequency.setValueAtTime(650, now);
      voice.abFilter.frequency.exponentialRampToValueAtTime(3800, now + 0.15);
      voice.abFilter.frequency.setTargetAtTime(3000, now + 0.16, 0.25);
      voice.abWhooshUntil = now + 0.4;
    }
    voice.wasBoosting = boost;
    if (now >= voice.abWhooshUntil) {
      voice.abFilter.frequency.setTargetAtTime(boost ? 3000 : 2000, now, 0.1);
    }
    voice.abGain.gain.setTargetAtTime(boost ? 0.09 : 0, now, boost ? 0.03 : 0.15);

    voice.whineOsc.frequency.setTargetAtTime(pitch * 2.02, now, 0.06);
    voice.whineFilter.frequency.setTargetAtTime(pitch * 3.4, now, 0.08);
    voice.whineGain.gain.setTargetAtTime(boost ? 0.02 : 0, now, boost ? 0.04 : 0.12);
  }

  // shared output stage for one-shots (§13): a volume scaler with optional
  // stereo pan, fed from the sfx bus — remote-sound playback reuses the crash
  // panning maths, so every positioned sound builds the same little chain.
  // Returns null when the requested level is inaudible, so callers skip
  // building nodes for sounds nobody can hear.
  function sfxOut(options) {
    const volume = clamp(options.volume == null ? 1 : Number(options.volume), 0, 1);
    if (volume <= 0.01) return null;
    const out = ctx.createGain();
    out.gain.value = volume;
    if (ctx.createStereoPanner) {
      const panner = ctx.createStereoPanner();
      panner.pan.value = clamp(Number(options.pan) || 0, -1, 1);
      out.connect(panner);
      panner.connect(sfxBus);
    } else {
      out.connect(sfxBus);
    }
    return out;
  }

  function crash(impact, opts) {
    if (muted) return;
    const audio = ensureContext();
    if (!audio || audio.state !== 'running') return;

    const now = audio.currentTime;

    const options = opts || {};
    const requested = normalizeKey(options.carKey);
    const fallback = carKeys[0] || 'car_comet';
    const key = requested && PROFILES[requested] ? requested : fallback;
    // per-car limiter: one car's crashes can't machine-gun, but distinct
    // cars crashing in the same window (a pileup) each get their own sound —
    // a single global stamp muted every crash but the first
    if (now - (lastCrashAt.get(key) ?? -1) < 0.06) return;
    const profile = PROFILES[key] || PROFILES.car_comet;
    const strength = clamp((Number(impact) || 120) / 320, 0.18, 1.15);
    const volume = clamp(options.volume == null ? 1 : Number(options.volume), 0, 1);
    if (volume <= 0.01) return;
    lastCrashAt.set(key, now);

    const pan = clamp(Number(options.pan) || 0, -1, 1);
    const out = audio.createGain();
    out.gain.value = volume;
    if (audio.createStereoPanner) {
      const panner = audio.createStereoPanner();
      panner.pan.value = pan;
      out.connect(panner);
      panner.connect(sfxBus);
    } else {
      out.connect(sfxBus);
    }

    const duration = profile.crash.length * (0.75 + strength * 0.5);
    const clank = profile.crash.clank * (0.9 + strength * 0.25);

    // 1) impact crack: a few ms of bright white noise — the transient that
    //    makes the hit read as metal-on-metal instead of a dull bump
    const crack = audio.createBufferSource();
    crack.buffer = whiteNoise || makeNoiseBuffer(audio, 1);
    crack.loop = true;
    const crackFilter = audio.createBiquadFilter();
    crackFilter.type = 'highpass';
    crackFilter.frequency.value = Math.max(800, clank * 0.9);
    crackFilter.Q.value = 0.7;
    const crackGain = audio.createGain();
    crackGain.gain.setValueAtTime(0.0001, now);
    crackGain.gain.exponentialRampToValueAtTime(0.28 * strength, now + 0.003);
    crackGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.02);
    crack.connect(crackFilter);
    crackFilter.connect(crackGain);
    crackGain.connect(out);
    crack.start(now);
    crack.stop(now + 0.06);

    // 2) gritty pink-noise crunch sweeping down — pink instead of white so
    //    it reads as grit and rumble rather than radio static
    const noise = audio.createBufferSource();
    noise.buffer = pinkNoise || makePinkBuffer(audio, 1);
    noise.loop = true;
    const noiseFilter = audio.createBiquadFilter();
    noiseFilter.type = 'lowpass';
    noiseFilter.frequency.setValueAtTime(profile.crash.filterHi, now);
    noiseFilter.frequency.exponentialRampToValueAtTime(profile.crash.filterLo, now + duration * 0.9);
    noiseFilter.Q.value = 1.1;
    const noiseGain = audio.createGain();
    noiseGain.gain.setValueAtTime(0.0001, now);
    noiseGain.gain.exponentialRampToValueAtTime(0.42 * strength, now + 0.01);
    noiseGain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    noise.connect(noiseFilter);
    noiseFilter.connect(noiseGain);
    noiseGain.connect(out);
    noise.start(now);
    noise.stop(now + duration + 0.03);

    // 3) low body thud
    const thud = audio.createOscillator();
    thud.type = 'sine';
    thud.frequency.setValueAtTime(profile.crash.thudHi, now);
    thud.frequency.exponentialRampToValueAtTime(profile.crash.thudLo, now + duration * 0.7);
    const thudGain = audio.createGain();
    thudGain.gain.setValueAtTime(0.0001, now);
    thudGain.gain.exponentialRampToValueAtTime(0.62 * strength, now + 0.012);
    thudGain.gain.exponentialRampToValueAtTime(0.0001, now + duration * 0.8);
    thud.connect(thudGain);
    thudGain.connect(out);
    thud.start(now);
    thud.stop(now + duration + 0.02);

    // 4) inharmonic clank bank: real metal rings at non-integer partial
    //    ratios, each with its own decay; a little random detune per hit so
    //    repeated crashes don't sound identical
    const partials = [
      { mult: 1.00, level: 0.10, decay: 0.10 + strength * 0.05 },
      { mult: 1.41, level: 0.06, decay: 0.08 },
      { mult: 2.13, level: 0.038, decay: 0.06 },
      { mult: 2.92, level: 0.024, decay: 0.045 },
    ];
    for (const p of partials) {
      const osc = audio.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(clank * p.mult * (0.97 + Math.random() * 0.06), now);
      const gain = audio.createGain();
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(p.level * strength, now + 0.004);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + p.decay + strength * 0.04);
      osc.connect(gain);
      gain.connect(out);
      osc.start(now);
      osc.stop(now + p.decay + 0.1);
    }
  }

  // countdown / menu blip (§6.3): short synth beep — low for 3-2-1, high
  // for GO
  function blip(freq, opts) {
    if (muted) return;
    const audio = ensureContext();
    if (!audio || audio.state !== 'running') return;
    const now = audio.currentTime;
    const options = opts || {};
    const duration = options.duration || 0.12;
    const level = options.level == null ? 0.3 : Number(options.level);
    const osc = audio.createOscillator();
    osc.type = 'square';
    osc.frequency.setValueAtTime(freq || 440, now);
    const gain = audio.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(level, now + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    osc.connect(gain);
    gain.connect(sfxBus);
    osc.start(now);
    osc.stop(now + duration + 0.03);
  }

  // comet's NITRO DASH: a burst of filtered noise whose band sweeps up fast —
  // the sound of air tearing past the car as it launches. §13 added the
  // {pan, volume} outputs so remote NITRO/GUST/FLIGHT playback can be placed
  // in stereo by distance.
  function whoosh(opts) {
    if (muted) return;
    const audio = ensureContext();
    if (!audio || audio.state !== 'running') return;

    const now = audio.currentTime;
    const options = opts || {};
    const duration = options.duration || 0.5;
    const level = options.level == null ? 0.5 : Number(options.level);
    if (level <= 0.01) return;
    const out = sfxOut(options);
    if (!out) return;

    const noise = audio.createBufferSource();
    noise.buffer = pinkNoise || makePinkBuffer(audio, 1);
    const band = audio.createBiquadFilter();
    band.type = 'bandpass';
    band.Q.value = 1.1;
    band.frequency.setValueAtTime(280, now);
    band.frequency.exponentialRampToValueAtTime(3400, now + duration * 0.7);
    const gain = audio.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(level, now + 0.05);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    noise.connect(band);
    band.connect(gain);
    gain.connect(out);
    noise.start(now);
    noise.stop(now + duration + 0.05);
  }

  // boulder's CHARGE (§6.6): a low grinding rumble — pink noise dragged
  // through a lowpass that sinks as the charge bites, over a sub thump that
  // drops out of the chest
  function rumble(opts) {
    if (muted) return;
    const audio = ensureContext();
    if (!audio || audio.state !== 'running') return;

    const now = audio.currentTime;
    const options = opts || {};
    const duration = options.duration || 0.55;
    const level = options.level == null ? 0.6 : Number(options.level);
    if (level <= 0.01) return;
    const out = sfxOut(options);
    if (!out) return;

    // gritty low noise: lowpass sinking 280 -> 70 Hz
    const noise = audio.createBufferSource();
    noise.buffer = pinkNoise || makePinkBuffer(audio, 1);
    noise.loop = true;
    const lp = audio.createBiquadFilter();
    lp.type = 'lowpass';
    lp.Q.value = 0.9;
    lp.frequency.setValueAtTime(280, now);
    lp.frequency.exponentialRampToValueAtTime(70, now + duration);
    const nGain = audio.createGain();
    nGain.gain.setValueAtTime(0.0001, now);
    nGain.gain.exponentialRampToValueAtTime(level * 0.75, now + 0.05);
    nGain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    noise.connect(lp);
    lp.connect(nGain);
    nGain.connect(out);
    noise.start(now);
    noise.stop(now + duration + 0.05);

    // sub thump underneath, 60 -> 34 Hz
    const sub = audio.createOscillator();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(60, now);
    sub.frequency.exponentialRampToValueAtTime(34, now + duration * 0.8);
    const sGain = audio.createGain();
    sGain.gain.setValueAtTime(0.0001, now);
    sGain.gain.exponentialRampToValueAtTime(level * 0.55, now + 0.025);
    sGain.gain.exponentialRampToValueAtTime(0.0001, now + duration * 0.85);
    sub.connect(sGain);
    sGain.connect(out);
    sub.start(now);
    sub.stop(now + duration + 0.05);
  }

  // mosey's SILK RIDE (§6.6): a soft high shimmer — airy bandpassed noise
  // plus three high partials that bloom and fade like light off silk
  function shimmer(opts) {
    if (muted) return;
    const audio = ensureContext();
    if (!audio || audio.state !== 'running') return;

    const now = audio.currentTime;
    const options = opts || {};
    const duration = options.duration || 0.7;
    const level = options.level == null ? 0.32 : Number(options.level);
    if (level <= 0.01) return;
    const out = sfxOut(options);
    if (!out) return;

    // airy noise through a high bandpass sweeping 1400 -> 5200 Hz
    const noise = audio.createBufferSource();
    noise.buffer = whiteNoise || makeNoiseBuffer(audio, 1);
    const bp = audio.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.value = 1.6;
    bp.frequency.setValueAtTime(1400, now);
    bp.frequency.exponentialRampToValueAtTime(5200, now + duration * 0.8);
    const nGain = audio.createGain();
    nGain.gain.setValueAtTime(0.0001, now);
    nGain.gain.exponentialRampToValueAtTime(level * 0.5, now + 0.08);
    nGain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    noise.connect(bp);
    bp.connect(nGain);
    nGain.connect(out);
    noise.start(now);
    noise.stop(now + duration + 0.05);

    // three high partials with staggered blooms
    const partials = [
      { f: 1318, t: 0.00, d: 0.30 },
      { f: 1976, t: 0.06, d: 0.32 },
      { f: 2637, t: 0.12, d: 0.34 },
    ];
    for (const p of partials) {
      const osc = audio.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(p.f, now + p.t);
      const g = audio.createGain();
      g.gain.setValueAtTime(0.0001, now + p.t);
      g.gain.exponentialRampToValueAtTime(level, now + p.t + 0.03);
      g.gain.exponentialRampToValueAtTime(0.0001, now + p.t + p.d);
      osc.connect(g);
      g.connect(out);
      osc.start(now + p.t);
      osc.stop(now + p.t + p.d + 0.05);
    }
  }

  // ridge's CANNON fire (§6.6): a sharp dry crack — a few ms of bright white
  // noise over a midrange snap, no tail (the blast landing has its own boom)
  function crack(opts) {
    if (muted) return;
    const audio = ensureContext();
    if (!audio || audio.state !== 'running') return;

    const now = audio.currentTime;
    const options = opts || {};
    const level = options.level == null ? 0.55 : Number(options.level);
    if (level <= 0.01) return;
    const out = sfxOut(options);
    if (!out) return;

    // bright transient: white noise through an 1800 Hz highpass
    const noise = audio.createBufferSource();
    noise.buffer = whiteNoise || makeNoiseBuffer(audio, 1);
    const hp = audio.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 1800;
    const nGain = audio.createGain();
    nGain.gain.setValueAtTime(0.0001, now);
    nGain.gain.exponentialRampToValueAtTime(level, now + 0.004);
    nGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.06);
    noise.connect(hp);
    hp.connect(nGain);
    nGain.connect(out);
    noise.start(now);
    noise.stop(now + 0.09);

    // midrange snap underneath for body, 820 -> 240 Hz
    const snap = audio.createOscillator();
    snap.type = 'square';
    snap.frequency.setValueAtTime(820, now);
    snap.frequency.exponentialRampToValueAtTime(240, now + 0.05);
    const sGain = audio.createGain();
    sGain.gain.setValueAtTime(0.0001, now);
    sGain.gain.exponentialRampToValueAtTime(level * 0.5, now + 0.004);
    sGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.07);
    snap.connect(sGain);
    sGain.connect(out);
    snap.start(now);
    snap.stop(now + 0.1);
  }

  // a cannon blast landing (§6.6): a deep boom — a sub sine dropping
  // 110 -> 28 Hz under a lowpassed pink-noise burst
  function boom(opts) {
    if (muted) return;
    const audio = ensureContext();
    if (!audio || audio.state !== 'running') return;

    const now = audio.currentTime;
    const options = opts || {};
    const duration = options.duration || 0.55;
    const level = options.level == null ? 0.65 : Number(options.level);
    if (level <= 0.01) return;
    const out = sfxOut(options);
    if (!out) return;

    // sub drop: the chest punch
    const sub = audio.createOscillator();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(110, now);
    sub.frequency.exponentialRampToValueAtTime(28, now + duration * 0.7);
    const sGain = audio.createGain();
    sGain.gain.setValueAtTime(0.0001, now);
    sGain.gain.exponentialRampToValueAtTime(level, now + 0.012);
    sGain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    sub.connect(sGain);
    sGain.connect(out);
    sub.start(now);
    sub.stop(now + duration + 0.05);

    // noise body: lowpass sinking 900 -> 110 Hz
    const noise = audio.createBufferSource();
    noise.buffer = pinkNoise || makePinkBuffer(audio, 1);
    noise.loop = true;
    const lp = audio.createBiquadFilter();
    lp.type = 'lowpass';
    lp.Q.value = 0.8;
    lp.frequency.setValueAtTime(900, now);
    lp.frequency.exponentialRampToValueAtTime(110, now + duration * 0.9);
    const nGain = audio.createGain();
    nGain.gain.setValueAtTime(0.0001, now);
    nGain.gain.exponentialRampToValueAtTime(level * 0.55, now + 0.01);
    nGain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    noise.connect(lp);
    lp.connect(nGain);
    nGain.connect(out);
    noise.start(now);
    noise.stop(now + duration + 0.05);
  }

  // crossing the finish line: a bright three-note fanfare — distinctly NOT
  // the checkpoint blip
  function finish() {
    if (muted) return;
    const audio = ensureContext();
    if (!audio || audio.state !== 'running') return;
    const now = audio.currentTime;
    // soften the square-wave bite so the fanfare reads bright, not piercing
    const tone = audio.createBiquadFilter();
    tone.type = 'lowpass';
    tone.frequency.value = 2600;
    tone.Q.value = 0.8;
    tone.connect(sfxBus);
    const notes = [
      { f: 660, t: 0.00, d: 0.11 },
      { f: 880, t: 0.10, d: 0.11 },
      { f: 1320, t: 0.20, d: 0.30 },
    ];
    for (const n of notes) {
      const osc = audio.createOscillator();
      osc.type = 'square';
      osc.frequency.setValueAtTime(n.f, now + n.t);
      const gain = audio.createGain();
      gain.gain.setValueAtTime(0.0001, now + n.t);
      gain.gain.exponentialRampToValueAtTime(0.28, now + n.t + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + n.t + n.d);
      osc.connect(gain);
      gain.connect(tone);
      osc.start(now + n.t);
      osc.stop(now + n.t + n.d + 0.03);
    }
  }

  // ---------------------------------------------------------------- DANCE (§14)
  // A procedural disco loop: four-on-the-floor kick, off-beat hats, a clap on
  // the backbeat, an octave-jumping synth bass and a 16th-note arpeggio with a
  // wobbling lowpass. Chords cycle Am - F - C - G over four bars. No assets and
  // no clock sync: every client runs its own copy off the mode message.

  const midiHz = (m) => 440 * Math.pow(2, (m - 69) / 12);

  // four bars of A-minor disco: i - VI - III - VII (bass root + arp chord)
  const MUSIC_CHORDS = [
    { bass: 45, notes: [57, 60, 64, 69] }, // Am — A2 | A3 C4 E4 A4
    { bass: 41, notes: [53, 57, 60, 65] }, // F  — F2 | F3 A3 C4 F4
    { bass: 48, notes: [55, 60, 64, 67] }, // C  — C3 | G3 C4 E4 G4
    { bass: 43, notes: [55, 59, 62, 67] }, // G  — G2 | G3 B3 D4 G4
  ];

  function musicKick(time) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(150, time);
    osc.frequency.exponentialRampToValueAtTime(46, time + 0.10);
    gain.gain.setValueAtTime(0.85, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + 0.24);
    osc.connect(gain);
    gain.connect(musicBus);
    osc.start(time);
    osc.stop(time + 0.26);
  }

  function musicClap(time) {
    const src = ctx.createBufferSource();
    src.buffer = whiteNoise;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 1900;
    bp.Q.value = 1.1;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.4, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + 0.16);
    src.connect(bp);
    bp.connect(gain);
    gain.connect(musicBus);
    src.start(time, Math.random() * 0.5);
    src.stop(time + 0.18);
  }

  function musicHat(time, open) {
    const src = ctx.createBufferSource();
    src.buffer = whiteNoise;
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 7500;
    const gain = ctx.createGain();
    const len = open ? 0.11 : 0.035;
    gain.gain.setValueAtTime(open ? 0.22 : 0.13, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + len);
    src.connect(hp);
    hp.connect(gain);
    gain.connect(musicBus);
    src.start(time, Math.random() * 0.5);
    src.stop(time + len + 0.02);
  }

  function musicBass(time, midi) {
    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.value = midiHz(midi);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.Q.value = 5;
    lp.frequency.setValueAtTime(950, time);
    lp.frequency.exponentialRampToValueAtTime(240, time + 0.16);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.exponentialRampToValueAtTime(0.30, time + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.001, time + 0.19);
    osc.connect(lp);
    lp.connect(gain);
    gain.connect(musicBus);
    osc.start(time);
    osc.stop(time + 0.21);
  }

  function musicArp(time, midi) {
    const osc = ctx.createOscillator();
    osc.type = 'square';
    osc.frequency.value = midiHz(midi);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 1300;          // centre; the wobble LFO swings it
    lp.Q.value = 9;
    if (musicLfoGain) musicLfoGain.connect(lp.frequency);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.exponentialRampToValueAtTime(0.10, time + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.001, time + 0.10);
    osc.connect(lp);
    lp.connect(gain);
    gain.connect(musicBus);
    osc.start(time);
    osc.stop(time + 0.12);
  }

  // one 16th-note step of the loop
  function musicStepPlay(step, time) {
    const bar = (step >> 4) % MUSIC_CHORDS.length;
    const beat = step & 15;
    const chord = MUSIC_CHORDS[bar];
    if (beat % 4 === 0) musicKick(time);                 // four on the floor
    if (beat === 4 || beat === 12) musicClap(time);      // clap on 2 and 4
    if (beat % 2 === 0) musicHat(time, beat % 4 === 2);  // 8ths, open off-beat
    if (beat % 2 === 0) musicBass(time, chord.bass + (beat % 4 === 2 ? 12 : 0));
    musicArp(time, chord.notes[step % chord.notes.length] + 12); // 16th shimmer
  }

  // look-ahead scheduler: step the grid a touch ahead of the audio clock
  function musicPump() {
    if (!musicPlaying || !ctx) return;
    const stepDur = 60 / MUSIC_BPM / 4;
    while (musicNextTime < ctx.currentTime + MUSIC_AHEAD_S) {
      musicStepPlay(musicStep, musicNextTime);
      musicNextTime += stepDur;
      musicStep = (musicStep + 1) % 64;
    }
  }

  function startMusic() {
    if (!ensureContext()) return;
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    if (musicPlaying) return;
    if (!musicBus) {
      musicBus = ctx.createGain();
      musicBus.gain.value = 0;
      musicBus.connect(compNode || master);
    }
    musicPlaying = true;
    musicStep = 0;
    musicNextTime = ctx.currentTime + 0.08;
    // the filter-wobble LFO: one slow sine feeding every arp note's cutoff
    musicLfo = ctx.createOscillator();
    musicLfo.type = 'sine';
    musicLfo.frequency.value = (MUSIC_BPM / 60) * 0.5; // wobble every two beats
    musicLfoGain = ctx.createGain();
    musicLfoGain.gain.value = 700;
    musicLfo.connect(musicLfoGain);
    musicLfo.start();
    musicBus.gain.cancelScheduledValues(ctx.currentTime);
    musicBus.gain.setValueAtTime(0, ctx.currentTime);
    musicBus.gain.linearRampToValueAtTime(
      document.hidden ? 0 : MUSIC_BUS_LEVEL, ctx.currentTime + 0.4);
    if (musicTimer) clearInterval(musicTimer);
    musicTimer = setInterval(musicPump, MUSIC_LOOKAHEAD_MS);
    musicPump();
  }

  function stopMusic() {
    if (!musicPlaying) return;
    musicPlaying = false;
    if (musicTimer) { clearInterval(musicTimer); musicTimer = null; }
    if (musicLfo) {
      try { musicLfo.stop(); } catch { /* already stopped */ }
      musicLfo = null;
    }
    musicLfoGain = null;
    if (musicBus && ctx) {
      // fade the bus so the few steps already scheduled ring out cleanly
      musicBus.gain.cancelScheduledValues(ctx.currentTime);
      musicBus.gain.setValueAtTime(musicBus.gain.value, ctx.currentTime);
      musicBus.gain.linearRampToValueAtTime(0, ctx.currentTime + 0.25);
    }
  }

  function boot() {
    muted = readMuted();
    volumeLevel = readVolume();
    window.addEventListener('pointerdown', unlock, { passive: true });
    window.addEventListener('keydown', unlock);
    document.addEventListener('visibilitychange', () => {
      if (!ctx) return;
      if (document.hidden) {
        if (voices.length) glide(engineBus.gain, 0, 0.08);
        if (musicPlaying && musicBus) glide(musicBus.gain, 0, 0.12);
      } else {
        if (engineWanted) glide(engineBus.gain, 1, 0.2);
        if (musicPlaying && musicBus) {
          // the hidden tab throttles timers — resync the scheduler so it
          // doesn't dump a burst of missed steps the moment we're back
          musicNextTime = ctx.currentTime + 0.06;
          glide(musicBus.gain, MUSIC_BUS_LEVEL, 0.25);
        }
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }

  return {
    unlock,
    startEngine,
    stopEngine,
    updateEngine,
    setCar,
    configure,
    crash,
    blip,
    whoosh,
    rumble,
    shimmer,
    crack,
    boom,
    finish,
    startMusic,
    stopMusic,
    get musicPlaying() { return musicPlaying; },
    setMuted,
    toggleMute,
    setVolume,
    changeVolume,
    get muted() { return muted; },
    get volume() { return volumeLevel; },
    get ready() { return !!ctx && ctx.state === 'running'; },
    get contextState() { return ctx ? ctx.state : 'none'; },
    get profile() { return carKeys[0]; },
    get debug() {
      const voice = voices[0];
      if (!voice || !ctx) {
        return { contextState: ctx ? ctx.state : 'none', engine: false };
      }
      return {
        contextState: ctx.state,
        engine: true,
        wanted: engineWanted,
        voices: voices.length,
        profile: carKeys[0],
        pitch: Math.round(voice.oscA.frequency.value),
        level: Math.round(voice.engineGain.gain.value * 1000) / 1000,
        noise: Math.round(voice.noiseGain.gain.value * 1000) / 1000,
        cutoff: Math.round(voice.filter.frequency.value),
        bus: Math.round(engineBus.gain.value * 100) / 100,
      };
    },
  };
})();

window.DustAudio = DustAudio;
