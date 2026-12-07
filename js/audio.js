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
  let engine = null;
  let noiseBuffer = null;
  let currentCar = 'car_comet';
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

  function applyProfile(key) {
    if (!engine) return;
    const profile = PROFILES[key] || PROFILES.car_comet;
    if (engine.profileKey === key) return;
    engine.profileKey = key;
    engine.profile = profile;
    engine.oscA.type = profile.waveA;
    engine.oscB.type = profile.waveB;
    engine.oscB.detune.value = profile.detune;
    engine.gainB.gain.value = profile.mixB;
    engine.gainSub.gain.value = profile.mixSub;
    engine.filter.Q.value = profile.filterQ;
    engine.lfo.frequency.value = profile.lfoRate || 0.01;
    engine.lfoDepth.gain.value = profile.lfoDepth;
  }

  function buildEngine(audio) {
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

    oscA.connect(gainA);
    gainA.connect(mix);
    oscB.connect(gainB);
    gainB.connect(mix);
    oscSub.connect(gainSub);
    gainSub.connect(mix);
    mix.connect(filter);
    filter.connect(engineGain);
    engineGain.connect(engineBus);

    noiseSrc.connect(noiseFilter);
    noiseFilter.connect(noiseGain);
    noiseGain.connect(engineGain);

    lfo.connect(lfoDepth);
    lfoDepth.connect(engineGain.gain);

    oscA.start();
    oscB.start();
    oscSub.start();
    noiseSrc.start();
    lfo.start();

    engine = {
      oscA, oscB, oscSub,
      gainA, gainB, gainSub,
      mix, filter, engineGain,
      noiseSrc, noiseFilter, noiseGain,
      lfo, lfoDepth,
      profileKey: null,
      profile: null,
    };
  }

  function unlock() {
    const audio = ensureContext();
    if (!audio) return;
    if (audio.state === 'suspended') audio.resume().catch(() => {});
  }

  function startEngine() {
    const audio = ensureContext();
    if (!audio) return;
    if (audio.state === 'suspended') audio.resume().catch(() => {});
    if (!engine) buildEngine(audio);
    engineWanted = true;
    applyProfile(currentCar);
    glide(engineBus.gain, document.hidden ? 0 : 1, 0.14);
  }

  function stopEngine() {
    engineWanted = false;
    if (engine) glide(engineBus.gain, 0, 0.11);
  }

  function setCar(key) {
    if (!key) return;
    const normalized = normalizeKey(key);
    currentCar = PROFILES[normalized] ? normalized : 'car_comet';
    if (engine) applyProfile(currentCar);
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

  function updateEngine(opts) {
    if (!engine || !ctx) {
      if (opts && opts.active) startEngine();
      return;
    }
    const options = opts || {};
    const requested = normalizeKey(options.carKey);
    const key = requested && PROFILES[requested] ? requested : currentCar;
    if (key !== currentCar) currentCar = key;
    applyProfile(key);

    const profile = PROFILES[key] || PROFILES.car_comet;
    const maxSpeed = Math.max(60, Number(options.maxSpeed) || 300);
    const speed = Math.abs(Number(options.speed) || 0);
    const ratio = Math.min(1, speed / maxSpeed);
    const throttle = Number(options.throttle) || 0;
    const forward = throttle > 0;
    const load = forward ? 1 : 0;
    const rev = clamp(Math.pow(ratio, 0.72) * 0.9 + load * 0.1, 0, 1);
    const fuel = Number.isFinite(options.fuel) ? options.fuel : 1;
    const damage = clamp(Number(options.damage) || 0, 0, 1);
    const sand = options.terrain === 'sand';

    // Coasting (no forward input) keeps a quieter voice, fading out by ~10 MPH.
    // Game speed units map to MPH at 0.35, so 29 units is roughly 10 MPH.
    const COAST_FLOOR = 29;
    const COAST_FADE = 26;
    const coast = forward ? 0 : clamp((speed - COAST_FLOOR) / COAST_FADE, 0, 1);

    const pitch = profile.idle + (profile.redline - profile.idle) * Math.pow(rev, 0.82);
    const now = ctx.currentTime;

    engine.oscA.frequency.setTargetAtTime(pitch, now, 0.055);
    engine.oscB.frequency.setTargetAtTime(pitch * profile.ratioB, now, 0.055);
    engine.oscSub.frequency.setTargetAtTime(pitch * profile.ratioSub, now, 0.06);

    const driveLevel = profile.gainIdle + profile.gainRev * rev + profile.gainThrottle * load;
    const coastLevel = (profile.gainIdle * 0.5 + profile.gainRev * rev * 0.42) * coast;
    let level = forward ? driveLevel : coastLevel;
    if (fuel <= 0) level *= 0.35;
    if (sand) level *= 1.08;
    engine.engineGain.gain.setTargetAtTime(level, now, forward ? 0.07 : 0.045);

    const cutoff = profile.filterMin + (profile.filterMax - profile.filterMin) * rev +
      load * 160 + (sand ? 180 : 0);
    engine.filter.frequency.setTargetAtTime(Math.max(120, cutoff), now, 0.07);

    const noise = profile.noiseIdle + (profile.noiseFull - profile.noiseIdle) * rev +
      (sand ? 0.025 : 0) + damage * 0.02 + load * 0.01;
    engine.noiseGain.gain.setTargetAtTime(Math.min(0.14, noise), now, 0.08);

    const noiseCutoff = profile.noiseFilterMin +
      (profile.noiseFilterMax - profile.noiseFilterMin) * rev + (sand ? 260 : 0);
    engine.noiseFilter.frequency.setTargetAtTime(noiseCutoff, now, 0.08);

    engine.lfoDepth.gain.setTargetAtTime(
      forward ? profile.lfoDepth * (0.5 + rev * 0.9) : 0,
      now,
      0.05
    );
  }

  function crash(impact, opts) {
    if (muted) return;
    const audio = ensureContext();
    if (!audio || audio.state !== 'running') return;

    const now = audio.currentTime;
    if (now - lastCrashAt < 0.06) return;

    const options = opts || {};
    const requested = normalizeKey(options.carKey);
    const key = requested && PROFILES[requested] ? requested : currentCar;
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

  function boot() {
    muted = readMuted();
    volumeLevel = readVolume();
    window.addEventListener('pointerdown', unlock, { passive: true });
    window.addEventListener('keydown', unlock);
    document.addEventListener('visibilitychange', () => {
      if (!engine || !ctx) return;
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
    crash,
    setMuted,
    toggleMute,
    setVolume,
    changeVolume,
    get muted() { return muted; },
    get volume() { return volumeLevel; },
    get ready() { return !!ctx && ctx.state === 'running'; },
    get contextState() { return ctx ? ctx.state : 'none'; },
    get profile() { return currentCar; },
    get debug() {
      if (!engine || !ctx) {
        return { contextState: ctx ? ctx.state : 'none', engine: false };
      }
      return {
        contextState: ctx.state,
        engine: true,
        wanted: engineWanted,
        profile: currentCar,
        pitch: Math.round(engine.oscA.frequency.value),
        level: Math.round(engine.engineGain.gain.value * 1000) / 1000,
        noise: Math.round(engine.noiseGain.gain.value * 1000) / 1000,
        cutoff: Math.round(engine.filter.frequency.value),
        bus: Math.round(engineBus.gain.value * 100) / 100,
      };
    },
  };
})();

window.DustAudio = DustAudio;
