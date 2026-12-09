// js/audio.js
// Dust Valley audio backend. Every sound is synthesized with the Web Audio
// API, so the game keeps its no-asset setup.
//
// - One engine voice per car type, driven by speed/throttle each frame.
// - Layered crash crunch that scales with impact and can be positioned in
//   stereo for nearby multiplayer crashes.
// - M mutes; the choice is remembered in localStorage.

const DustAudio = (() => {
  const STORAGE_KEY = 'dv_muted';
  const VOLUME_KEY = 'dv_volume';
  const MASTER_LEVEL = 0.72;
  const VOLUME_STEP = 0.1;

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
      crash: { thudHi: 112, thudLo: 38, filterHi: 2700, filterLo: 300, clank: 1500, length: 0.34 },
    },
  };

  let ctx = null;
  let master = null;
  let sfxBus = null;
  let engineBus = null;
  const voices = []; // one engine voice per local seat; seat 2 built on demand
  const carKeys = ['car_comet'];
  let noiseBuffer = null;
  let muted = false;
  let volumeLevel = 1;
  let engineWanted = false;
  let lastCrashAt = -1;

  const clamp = (value, low, high) => (value < low ? low : value > high ? high : value);

  function normalizeKey(key) {
    if (typeof key === 'string' && key.startsWith('ai_')) return 'car_' + key.slice(3);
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

  function makeNoiseBuffer(audio, seconds) {
    const frames = Math.max(1, Math.floor(audio.sampleRate * seconds));
    const buffer = audio.createBuffer(1, frames, audio.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < frames; i++) data[i] = Math.random() * 2 - 1;
    return buffer;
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

    noiseBuffer = makeNoiseBuffer(ctx, 1);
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
    voice.oscA.type = profile.waveA;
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
    noiseSrc.buffer = noiseBuffer || makeNoiseBuffer(audio, 1);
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
    // so 2P mode can duck each seat without touching the mix elsewhere
    const out = audio.createGain();
    out.gain.value = 1;
    out.connect(engineBus);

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
    abSrc.buffer = noiseBuffer || makeNoiseBuffer(audio, 1);
    abSrc.loop = true;
    const abFilter = audio.createBiquadFilter();
    abFilter.type = 'bandpass';
    abFilter.frequency.value = 2000;
    abFilter.Q.value = 0.6;
    const abGain = audio.createGain();
    abGain.gain.value = 0;

    abSrc.connect(abFilter);
    abFilter.connect(abGain);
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
      abSrc, abFilter, abGain,
      whineOsc, whineFilter, whineGain,
      out,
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
  // doesn't stack into clipping
  function configure(seats) {
    const n = seats === 2 ? 2 : 1;
    const level = n === 2 ? 0.6 : 1;
    for (const voice of voices) {
      if (voice && voice.out) glide(voice.out.gain, level, 0.08);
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

  function crash(impact, opts) {
    if (muted) return;
    const audio = ensureContext();
    if (!audio || audio.state !== 'running') return;

    const now = audio.currentTime;
    if (now - lastCrashAt < 0.06) return;

    const options = opts || {};
    const requested = normalizeKey(options.carKey);
    const fallback = carKeys[0] || 'car_comet';
    const key = requested && PROFILES[requested] ? requested : fallback;
    const profile = PROFILES[key] || PROFILES.car_comet;
    const strength = clamp((Number(impact) || 120) / 320, 0.18, 1.15);
    const volume = clamp(options.volume == null ? 1 : Number(options.volume), 0, 1);
    if (volume <= 0.01) return;
    lastCrashAt = now;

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

    // 1) gritty noise burst sweeping down
    const noise = audio.createBufferSource();
    noise.buffer = noiseBuffer;
    noise.loop = true;
    const noiseFilter = audio.createBiquadFilter();
    noiseFilter.type = 'lowpass';
    noiseFilter.frequency.setValueAtTime(profile.crash.filterHi, now);
    noiseFilter.frequency.exponentialRampToValueAtTime(profile.crash.filterLo, now + duration * 0.9);
    noiseFilter.Q.value = 0.9;
    const noiseGain = audio.createGain();
    noiseGain.gain.setValueAtTime(0.0001, now);
    noiseGain.gain.exponentialRampToValueAtTime(0.55 * strength, now + 0.01);
    noiseGain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    noise.connect(noiseFilter);
    noiseFilter.connect(noiseGain);
    noiseGain.connect(out);
    noise.start(now);
    noise.stop(now + duration + 0.03);

    // 2) low body thud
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

    // 3) short metallic clank
    const clank = profile.crash.clank * (0.9 + strength * 0.25);
    for (const [mult, level] of [[1, 0.10], [1.61, 0.055]]) {
      const osc = audio.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(clank * mult, now);
      const gain = audio.createGain();
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(level * strength, now + 0.004);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.09 + strength * 0.07);
      osc.connect(gain);
      gain.connect(out);
      osc.start(now);
      osc.stop(now + 0.24);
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
  // the sound of air tearing past the car as it launches
  function whoosh(opts) {
    if (muted) return;
    const audio = ensureContext();
    if (!audio || audio.state !== 'running') return;

    const now = audio.currentTime;
    const options = opts || {};
    const duration = options.duration || 0.5;
    const level = options.level == null ? 0.5 : Number(options.level);
    if (level <= 0.01) return;

    const noise = audio.createBufferSource();
    noise.buffer = noiseBuffer || makeNoiseBuffer(audio, 1);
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
    gain.connect(sfxBus);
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
      gain.connect(sfxBus);
      osc.start(now + n.t);
      osc.stop(now + n.t + n.d + 0.03);
    }
  }

  function boot() {
    muted = readMuted();
    volumeLevel = readVolume();
    window.addEventListener('pointerdown', unlock, { passive: true });
    window.addEventListener('keydown', unlock);
    document.addEventListener('visibilitychange', () => {
      if (!ctx || !voices.length) return;
      if (document.hidden) glide(engineBus.gain, 0, 0.08);
      else if (engineWanted) glide(engineBus.gain, 1, 0.2);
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
    finish,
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
