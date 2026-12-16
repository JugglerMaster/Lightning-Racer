// js/fx.js — the visual-quality switch (§39 of PLAN.md).
//
// One binary switch, three inputs:
//   - localStorage 'dv_fx' ('on'/'off') — the player's persisted choice
//   - the URL's ?fx=off / ?fx=on — a session override; probes use ?fx=off
//     as the kill switch, and it also rescues a player whose machine chokes
//     even though their stored choice says otherwise
//   - the pause-menu FX button (wired in js/main.js) — a live toggle that
//     persists the new choice
//
// "Off" gates the atmosphere layer: the sun-raked shadows (buildings,
// props, the car rake), tumbleweeds, wind dust, exhaust puffs, speed
// streaks and crash sparks/flash. The static world wear — road decals and
// building weathering — stays: it is baked once into textures/geometry and
// costs nothing per frame, so stripping it would buy no performance.
//
// The car's contact shadow itself (the small ellipse that has always sat
// under the cars) also stays — it is grounding, not atmosphere; FX off just
// drops the rake offset back to the classic tucked position.
//
// §40/§41 consult DVFX.enabled() before building the expensive full-screen
// passes (ColorMatrixFX grade, VignetteFX, GlowFX, WobbleFX, the dusk
// darkness layer): a low-end PC flips one button and never pays for them.

window.DVFX = (function () {
  const KEY = 'dv_fx';

  function urlOverride() {
    try {
      const v = new URLSearchParams(location.search).get('fx');
      if (v === 'off' || v === '0') return false;
      if (v === 'on' || v === '1') return true;
    } catch { /* malformed URL: fall through to storage */ }
    return null;
  }

  function stored() {
    try { return localStorage.getItem(KEY); } catch { return null; }
  }

  // URL wins over storage; storage wins over the default (on)
  let enabled = urlOverride() !== null ? urlOverride() : stored() !== 'off';

  const listeners = [];

  return {
    enabled() { return enabled; },

    // Flip the switch and notify the scene (js/main.js applyFx) + anyone
    // else listening. The URL override, if present, still wins on reload —
    // the persisted choice is written either way so the next plain load
    // honours it.
    set(v) {
      v = !!v;
      if (v === enabled) return;
      enabled = v;
      try { localStorage.setItem(KEY, v ? 'on' : 'off'); } catch { /* private mode */ }
      for (const fn of listeners) {
        try { fn(enabled); } catch (err) { console.warn('[fx] listener failed', err); }
      }
    },

    toggle() { this.set(!enabled); },

    onChange(fn) { listeners.push(fn); return fn; },
  };
})();
