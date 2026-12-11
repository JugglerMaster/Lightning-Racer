// js/handling.js
// Per-seat handling tuning, persisted in localStorage.dv_handling:
//   steer — steering sensitivity multiplier (0.25..2, default 1) applied to
//           the car's turn rate; low values dull quick corrections at speed
//   drive — who's driving this seat:
//           'manual' — the player drives (default)
//           'assist' — assistant driver: DustAutopilot handles steering and
//                      routing (gas pump / mechanic shop as needed); the
//                      player keeps gas, brakes, handbrake and boost
//           'kid'    — kid mode: DustAutopilot drives the seat completely
// Settings are per-seat so split-screen parents and kids can tune their own
// seats. Stored as {"0":{"steer":1,"drive":"manual"},"1":{...}}; the old
// boolean 'kid' flag is migrated on load.

const HANDLING_STORAGE_KEY = 'dv_handling';
const DRIVE_MODES = ['manual', 'assist', 'kid'];

const DustHandling = (() => {
  const DEFAULTS = { steer: 1, drive: 'manual' };
  let table = load();

  function load() {
    try {
      const raw = localStorage.getItem(HANDLING_STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : null;
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (e) {
      return {};
    }
  }

  function save() {
    try {
      localStorage.setItem(HANDLING_STORAGE_KEY, JSON.stringify(table));
    } catch (e) { /* private mode etc. — settings just won't persist */ }
  }

  function entry(seat) {
    if (!table[seat] || typeof table[seat] !== 'object') {
      table[seat] = Object.assign({}, DEFAULTS);
    }
    const e = table[seat];
    // migrate the old boolean kid flag to the drive-mode string
    if (!e.drive && typeof e.kid === 'boolean') e.drive = e.kid ? 'kid' : 'manual';
    if (DRIVE_MODES.indexOf(e.drive) < 0) e.drive = 'manual';
    return e;
  }

  return {
    steer(seat) {
      const v = Number(entry(seat).steer);
      return isFinite(v) && v > 0 ? Phaser.Math.Clamp(v, 0.25, 2) : 1;
    },
    setSteer(seat, v) {
      entry(seat).steer = Phaser.Math.Clamp(Number(v) || 1, 0.25, 2);
      save();
    },
    mode(seat) {
      return entry(seat).drive;
    },
    setMode(seat, m) {
      if (DRIVE_MODES.indexOf(m) >= 0) {
        entry(seat).drive = m;
        save();
      }
    },
    reset(seat) {
      // CONTROLS panel "RESET DEFAULTS" puts this seat's handling back to
      // factory (steer 1, manual drive). The HUD badge and the autopilot read
      // the table live, so the switch lands on the next frame.
      const e = entry(seat);
      e.steer = DEFAULTS.steer;
      e.drive = DEFAULTS.drive;
      save();
    },
    cycleMode(seat) {
      const i = DRIVE_MODES.indexOf(entry(seat).drive);
      this.setMode(seat, DRIVE_MODES[(i + 1) % DRIVE_MODES.length]);
    },
    kid(seat) {
      return entry(seat).drive === 'kid';
    },
    assist(seat) {
      return entry(seat).drive === 'assist';
    },
  };
})();

// top-level const isn't a window property in classic scripts — expose it so
// the window.DustHandling guards in main.js / hud.js / cars.js work
window.DustHandling = DustHandling;