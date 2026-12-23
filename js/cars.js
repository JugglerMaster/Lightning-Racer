// js/cars.js
// Player car, AI traffic, parked cars, fuel/damage state.
// Heading: 0 = pointing up (screen -y), positive turns clockwise.
// Speeds are pixels/second.
//
// Split-screen: each local seat owns a "local" bundle — its own roster (fuel
// and damage are per-player), its current car, one-shot hints, its car and
// its input. The shared game state only holds what's true for the whole
// scene (mode, clock, multiplayer flag).

const ROSTER = [
  {
    key: 'car_comet', name: 'Comet', color: '#e05a48',
    blurb: 'fast · fragile · thirsty',
    maxSpeed: 350, accel: 300, grip: 7.5, turn: 3.3,
    fuelDrain: 0.0070, damageMult: 1.25, sandSpeed: 0.55, sandGrip: 0.42,
    // NITRO (§6.6): ~96 px forward teleport through cars and objects, with
    // brief i-frames (0.3 s) so the dash has an escape window
    ability: { kind: 'nitro', letter: 'N', cd: 6, name: 'NITRO' },
  },
  {
    key: 'car_boulder', name: 'Boulder', color: '#d8b98a',
    blurb: 'slow · tough · low fuel',
    maxSpeed: 300, accel: 200, grip: 10.0, turn: 2.3,
    fuelDrain: 0.0085, damageMult: 0.50, sandSpeed: 0.68, sandGrip: 0.62,
    boostRegen: 15, // faster boost recharge than the 25 s default
    // CHARGE (§6.6): a ~1 s unstoppable burst — 200% top speed, throttle
    // pinned, steering only. Plows through AI traffic and other seats (the
    // struck car is spun and damaged, the charger keeps his line); only
    // solid map contact ends it, with a 0.2 s damage grace afterwards
    ability: { kind: 'charge', letter: 'B', cd: 7, dur: 1, name: 'CHARGE' },
  },
  {
    key: 'car_mosey', name: 'Mosey', color: '#7fa8bd',
    blurb: 'balanced · sips fuel',
    maxSpeed: 325, accel: 245, grip: 9.0, turn: 2.7,
    fuelDrain: 0.0035, damageMult: 1.00, sandSpeed: 0.60, sandGrip: 0.50,
    boostRegen: 18, // faster boost recharge than the 25 s default
    // SILK RIDE (§6.6): 5 s of drift speed retention, full turn rate and
    // phasing through objects (walls stay solid); cannon still hurts but
    // never knocks him back. To OTHER players the remote proxy is fully
    // invisible (alpha 0 + tag hidden, remote.js §25) — his own seat keeps
    // the softer local silk alpha
    ability: { kind: 'silk', letter: 'S', cd: 8, dur: 5, name: 'SILK RIDE' },
  },
  {
    key: 'car_ridge', name: 'Ridge', color: '#82b866',
    blurb: 'jeep · owns the sand',
    maxSpeed: 330, accel: 250, grip: 8.0, turn: 2.9,
    fuelDrain: 0.0052, damageMult: 0.80, sandSpeed: 0.95, sandGrip: 0.95,
    // CANNON (§6.6): fast projectile, 240 px range or first car hit,
    // 5x-size shell with a compact 40 px blast and ~0.22 damage + knockback
    ability: { kind: 'cannon', letter: 'C', cd: 6, name: 'CANNON' },
  },
  {
    key: 'car_sparkle', name: 'Sparkle', color: '#a05ce8',
    blurb: 'fast · gusty · light',
    maxSpeed: 350, accel: 290, grip: 8.5, turn: 3.0,
    fuelDrain: 0.0065, damageMult: 1.10, sandSpeed: 0.55, sandGrip: 0.45,
    // GUST (§7): a 1.2 s sustained wind corridor — +35% top speed, +50% accel,
    // no i-frames — blowing a car-sized cloud line ahead of the nose. Every
    // car inside the line takes a continuous forward push on the decaying gk
    // field, and the first touch of the cloud also takes a one-shot blow
    // (§26): a point-blank car is thrown ~280 px down the lane, never damage
    ability: { kind: 'gust', letter: 'W', cd: 6, name: 'GUST' },
  },
  {
    key: 'car_blaze', name: 'Blaze', color: '#e8641f',
    blurb: 'loose · loud · flies',
    maxSpeed: 330, accel: 270, grip: 7.0, turn: 3.1,
    fuelDrain: 0.0058, damageMult: 0.95, sandSpeed: 0.60, sandGrip: 0.48,
    // FLIGHT (§9): 3 s airborne — climbs over cars, parked cars, traffic,
    // the other seat, the fountain and buildings (walls stay solid), immune
    // to every damage path, then settles back down with a landing nudge
    ability: { kind: 'flight', letter: 'L', cd: 7, dur: 3, name: 'FLIGHT' },
  },
];

// Car footprints (half-extents, world px): every car bakes to a 22 x 36
// grid; Blaze alone is half-width 11 x 36 (js/car-sprites.js header).
// Collision boxes are the sprite footprint itself — oriented along
// heading, nose and tail meeting bumper to bumper. The old radius-14
// circle let the 36 px cars' noses and tails poke 4 px past the contact
// point, and gave the 11 px-wide Blaze a hitbox 2.5x too wide for object
// collisions. Mirrored by CAR_HW/CAR_HL + _obb_mtv in server.py.
const CAR_HALF = {
  car_blaze: { hw: 5.5, hl: 18 },
};
const CAR_HALF_DEFAULT = { hw: 11, hl: 18 };
// "Regular car" length in world px (36). The dance rig's five rays run 2x
// this (js/main.js local seats + js/remote.js remote cars). Classic scripts
// share the global scope, so both files see this one definition.
const CAR_LEN = CAR_HALF_DEFAULT.hl * 2;

// Traffic / server car keys arrive ai_*-prefixed; normalise onto car_*.
// Traffic-scheme variants (ai_comet_soot; world.js AI_SCHEME_KEYS) resolve
// onto their model's canonical key first.
function carHalf(key) {
  let k = AI_SCHEME_VARIANT_TO_BASE[key] || key;
  if (k && k.indexOf('ai_') === 0) k = 'car_' + k.slice(3);
  return CAR_HALF[k] || CAR_HALF_DEFAULT;
}

// Boulder spin-out (§6.6): a car struck while Boulder's CHARGE is up loses
// steering and whips around for SPIN_TIME seconds at SPIN_RATE rad/s. The
// struck car's heading is forced by the spin (velocity is recomposed along the
// rotating heading every tick, so it swings out in an arc), then control
// returns the instant the timer runs out.
const SPIN_TIME = 0.9;
const SPIN_RATE = 11;

// CHARGE grace (§6.6, Boulder): the 0.2 s window right after CHARGE ends —
// by timeout or by solid contact — during which crash damage is suppressed,
// so the collision that ended the burst doesn't land on top of the plow
const CHARGE_GRACE = 0.2;

// Race-start grace (user-requested 2026-12-15): for START_GRACE seconds
// after GO the grid drives off clean — the car phases through everything
// dynamic (other seats, traffic, parked cars, buildings, gate posts, the
// fountain) but the map walls stay solid (clampToWorld is not phase-gated).
// The server mirrors the window: server.py's START_GRACE skips
// resolve_contacts for the same duration, so no layer shoves the packed
// grid apart while it scatters. Set per seat in main.js onNetGo.
const START_GRACE = 2.0;

// §38 phase-through: from the race mode message (stage) through the
// countdown until GO every car drives through everything dynamic — the grid
// packs in, traffic roams, nobody is shoved until GO. The server mirrors the
// window: server.py resolve_contacts skips seat-vs-seat contacts and runs a
// damage-only seat-vs-AI pass for the same phase range. Stage + countdown run
// at most STAGE_TIMEOUT + COUNTDOWN_STEP*3 ≈ 23 s; the margin covers it. Set
// per seat in main.js onNetMode (and onNetWelcome for a mid-stage joiner);
// onNetGo swaps it for the short START_GRACE at GO, onNetModeEnd zeroes it if
// the mode ends before GO.
const STAGE_PHASE_GRACE = 30.0;

// FLIGHT (§9, Blaze): the arc has to read as a real escape — a flyer cuts
// clean air (no rolling drag), takes no terrain or damage tax, and outruns
// road driving by 30% (user-locked 2026-12-10: flight must feel meaningfully
// faster than the road, not just immune to it)
const FLIGHT_SPEED_BONUS = 1.3;
const FLIGHT_DRAG = 0.18;      // clean-air resistance (road rolling drag is 0.44)

// HANDBRAKE DRIFT (user-requested 2026-12-11): the handbrake locks the rear
// wheels — they lose grip and step out. A handbrake turn should read as a real
// oversteer drift, not a clean carve with skid decals: the car pivots sharper
// than its momentum can follow, so the rear swings out at a visible slip angle.
// HANDBRAKE_SLIP is the target slip angle while the handbrake + steer are held
// (radians); HANDBRAKE_SLIDE_RATE is how fast the rear steps out (1/s, the
// time constant of the slide building). HANDBRAKE_TURN multiplies turn
// authority while the handbrake is down. Release and normal grip straightens
// the car back in line.
const HANDBRAKE_SLIP = 0.5;        // ~29° target slip angle while drifting
const HANDBRAKE_SLIDE_RATE = 5;    // s^-1 — the rear steps out in ~0.2 s
const HANDBRAKE_TURN = 1.5;        // turn-authority multiplier, handbrake down

// Lane-indexed following (Phase A of the AI-brain work) — mirrors the
// server's AI_LANE_* constants in server.py and the lane logic in its
// update_ai. Cars hold a lateral lane inside the 100 px ring band instead of
// stacking on the centerline: lanes at +/- AI_LANE_OFF px (car half-width
// ~11 px leaves a 13 px margin to the edge, and the 52 px lane-to-lane gap
// clears the 42 px AI_RR separation). The preferred lane is the right of
// traffic (the ring runs clockwise, so right = ring-inside); a faster car
// stuck behind a slower one in the same lane steps to the other lane to
// pass, and only returns once both lanes ahead are clear.
const AI_LANE_OFF = 26;       // lateral lane offset from the band centerline
const AI_LANE_COMMIT = 2.5;   // s a lane change is committed before reconsidering
const AI_LANE_DIFF = 34;      // lateral gap that counts as "same lane"
const AI_LANE_SLOW = 0.85;    // leader slower than this share of my cruise = blocker
// Per-band lane geometry (mirror of server.py _lane_off/_lane_range): the
// standard AI_LANE_OFF lane, pulled in on narrow bands so car + margin fit
// inside, and the |lat| window where lane logic applies. §61 reads the band
// half-width from the route sample under the car, so any loop shape (figure-8,
// angled bands, service roads) gets proportionate lanes.
const AI_LANE_MARGIN = 4;       // px kept between a lane-keeper's edge and the band edge
const AI_LANE_RANGE_PAD = 10;   // px past the band half-width where lane logic still applies

// Phase C no-pass windows (mirror of server.py AI_NO_PASS_*): lane changes
// are frozen near a merge point (a spur road meets the loop — exiting
// service cars join traffic here) or a sharp corner, so a merging car always
// meets a lane-stable wall of traffic and a lane change never swings a car
// wide of a corner onto the sand. Radii in px from the derived graph node.
const AI_NO_PASS_MERGE = 150;  // px around a merge point
const AI_NO_PASS_CORNER = 110; // px around a sharp corner

// Corner approach hold (mirror of server.py AI_CORNER_HOLD_DIST): inside this
// radius of a sharp node a car pace-matches any slower leader ahead — the
// corner aim compresses the lane separation to ~43 px, barely above the 42 px
// contact floor, so a pass started in the zone ends in contact.
const AI_CORNER_HOLD_DIST = 270; // px around a sharp corner

// Adhesion recovery cap (mirror of server.py AI_ADHERE_SPEED): an off-road
// merge crawls at this ABSOLUTE speed regardless of the car's cruise, so a
// fast car never slingshots past the loop-centerline aim it is chasing (a
// share of cruise would scale with a fast car's own speed).
const AI_ADHERE_SPEED = 170;   // px/s the adhered merge crawls at

// Shared game state: scene-wide facts, not per-seat
function createGameState() {
  return {
    mode: 'title',
    elapsed: 0,
    multiplayer: false,
  };
}

// Per-seat local state. Seat 1 is created with the scene; seat 2 is added
// when the join panel switches to 2 players.
function createLocal(scene, seat) {
  return {
    seat,
    roster: ROSTER.map((c) => ({
      key: c.key, name: c.name, color: c.color, blurb: c.blurb,
      maxSpeed: c.maxSpeed, accel: c.accel, grip: c.grip, turn: c.turn,
      fuelDrain: c.fuelDrain, damageMult: c.damageMult,
      sandSpeed: c.sandSpeed, sandGrip: c.sandGrip,
      ability: c.ability,
      fuel: 1.0, damage: 0,
    })),
    current: 0,
    // §58 car schemes: the seat's paintway overlay — a baked ai_* texture key
    // or null (STOCK, the roster paint). Cosmetic only: the roster entry, its
    // gauges and all ability state are untouched by a scheme change
    scheme: null,
    netJoinedOnce: false,
    lastLocation: null,
    garageHintShown: false,
    player: null,
    input: null,
    net: null,
    // fountain plaza menu (§6.2/§17): open flag, rendered hint (last
    // refusal reason), and a short reopen cooldown after a successful
    // activation (the server takes a beat to answer)
    fmOpen: false, fmHint: '', fmCooldown: 0,
    // race staging (§6.3): the AI convoy driver holds this seat's pedals
    staging: false, stageTarget: null, stageIndex: 0, stageStuck: 0,
  };
}

// ---------------------------------------------------------------- player car

function createPlayer(scene, local) {
  const car = local.roster[local.current];
  // the two seats spawn side by side so their cars never start on top of
  // each other
  const x = local.seat === 0 ? 500 : 560;
  const container = scene.add.container(x, 400).setDepth(10);
  const shadow = scene.add.ellipse(1, 3, 24, 34, 0x000000, 0.20);
  // CAR_BASE_SCALE maps the (possibly 4x baked) texture back onto the
  // 22 x 36 world footprint -- see js/textures.js
  const sprite = scene.add.sprite(0, 0, car.key).setOrigin(0.5, 0.5)
    .setScale(CAR_BASE_SCALE);
  // Boulder's static scoop (§6.6): a fixed dump-truck blade riding the nose.
  // Drawn once, shown only while CHARGE is up and hidden the instant it ends
  // — the ability carries no particles at all
  const scoop = scene.add.graphics();
  drawScoop(scoop);
  scoop.setVisible(false);
  container.add([shadow, sprite, scoop]);

  const player = {
    container, sprite, scoop, shadow,
    heading: Math.PI / 2,
    vx: 0, vy: 0, speed: 0,
    radius: 14,
    skidTimer: 0, dustTimer: 0, smokeTimer: 0, puffTimer: 0,
    crashCooldown: 0,
    chargeGrace: 0,     // CHARGE-end damage immunity window (Boulder, §6.6)
    startGrace: 0,      // race-start grace seconds left — phase-through while
                        // the grid scatters after GO (set in main.js onNetGo)
    outOfFuelShown: false,
    towTimer: 0,
    drifting: false, terrain: 'road',
    boost: 0,           // 0..1 boost meter, filled by eating at the Burger Dog
    boostActive: false, // true this frame while SPACE is feeding the meter
    steerHold: 0,       // seconds the current steer direction has been held
    lastSteer: 0,       // last steer value fed (binary -1/0/1 or analog)
    // car ability (§6.6): cooldown seconds left, active-effect seconds left,
    // and the ghost flag that disables every collision (staging fallback)
    abilityCd: 0, abilityActive: 0, abilityCdMax: 0,
    ghost: false,
    // Boulder spin-out (§6.6): seconds left of the whip + its direction
    spin: 0, spinDir: 1,
    // GUST push (§7): position-level decaying impulse — integrated and
    // decayed in updatePlayer like the traffic cannon knock (kx/ky), fed
    // per frame by updateGustWind while a Sparkle window is up
    gkx: 0, gky: 0,
    // GUST blow-away (§26): the one-shot "touched the cloud" flag — re-arms
    // when the car leaves the corridor or the last window closes
    gustBlown: false,
    // GUST cloud line (§7): the baked 44x128 cloud riding the nose, lazy
    // created on the first gust and shown only while the window is up
    gustCloud: null,
    // FLIGHT (§9): true for the 3 s arc while Blaze is airborne — gates the
    // building pass, every damage path and the scale/shadow ramp
    flying: false,
    // corner-jump ramp (§6.4): per-car launch cooldown seconds left and the
    // ramp flight seconds left. rampFly > 0 feeds the unified `flying` flag
    // below, so every flight behaviour gates on it for free
    rampCd: 0, rampFly: 0,
  };
  local.player = player;
  return player;
}

// Boulder's static scoop (§6.6): a dump-truck style blade in local container
// space — the sprite is portrait (22x36) with the nose at -y, so the blade
// spans the front edge, slightly wider than the body, with a bright cutting
// edge and two mounting brackets
function drawScoop(g) {
  g.clear();
  // blade body: wide trapezoid jutting past the nose
  g.fillStyle(0x8a8f96, 1);
  g.beginPath();
  g.moveTo(-17, -15);
  g.lineTo(-14, -26);
  g.lineTo(14, -26);
  g.lineTo(17, -15);
  g.closePath();
  g.fillPath();
  // dark outline
  g.lineStyle(1.5, 0x3a3f45, 1);
  g.strokePath();
  // bright cutting edge along the front
  g.lineStyle(2, 0xd8dde2, 1);
  g.lineBetween(-14, -26, 14, -26);
  // mounting brackets back to the chassis
  g.fillStyle(0x555b62, 1);
  g.fillRect(-11, -19, 4, 6);
  g.fillRect(7, -19, 4, 6);
}

function switchCar(scene, local, index) {
  if (index === local.current || index < 0 || index >= local.roster.length) return false;
  local.current = index;
  // §58: a scheme belongs to a model — the new car lands on STOCK paint.
  // The cookie/persistence sync lives at the call sites (the offline swap
  // paths and the online snapshot mirror), not here: onNetWelcome runs
  // switchCar too, and must not wipe the scheme the server just sent
  local.scheme = null;
  const car = local.roster[index];
  const player = local.player;
  player.sprite.setTexture(car.key);
  player.sprite.clearTint();
  player.scoop.setVisible(false);
  player.outOfFuelShown = false;
  player.towTimer = 0;
  // Ability state is per-car: wipe the old car's window so nothing leaks
  // across the swap — no inherited i-frames, no free CHARGE, no stale
  // cooldown locking out the new car's ability or feeding the HUD arc a
  // stale cd/cdMax pair. flying clears directly; the grounded reset
  // re-hides the wings next frame.
  player.abilityActive = 0;
  player.abilityCd = 0;
  player.abilityCdMax = 0;
  player.flying = false;
  player.chargeGrace = 0;
  if (window.DustAudio) DustAudio.setCar(car.key, local.seat);
  return true;
}

// §58: advance this seat's paintway overlay — STOCK → scheme A → scheme B →
// STOCK (CAR_SCHEME_KEYS pair order). Purely cosmetic: the roster entry, its
// gauges and all ability state stay the same car, so unlike switchCar nothing
// resets here. Returns the new scheme key (null = STOCK paint); a car without
// baked AI variants (Sparkle/Blaze) has an empty pair and refuses.
function cycleScheme(scene, local) {
  const car = local.roster[local.current];
  const pair = typeof CAR_SCHEME_KEYS !== 'undefined' ? CAR_SCHEME_KEYS[car.key] : null;
  if (!pair || !pair.length) return null;
  const at = local.scheme ? pair.indexOf(local.scheme) : -1;
  local.scheme = at + 1 < pair.length ? pair[at + 1] : null;
  const sprite = local.player && local.player.sprite;
  if (sprite) sprite.setTexture(local.scheme || car.key);
  return local.scheme;
}

// Hidden-geometry clip test (ping-77c705, mirror of tools/sim.py's
// ramp_hidden): a clip [axis, limit, side] silences the pad for positions
// past the band edge that hides it — side * coord > side * limit means the
// car sits on the asphalt above the tucked-under stretch, where the pad is
// invisible and must not launch anything.
function rampHidden(clips, x, y) {
  for (const c of clips || []) {
    const v = c[0] === 0 ? x : y;
    if (c[2] * v > c[2] * c[1]) return true;
  }
  return false;
}

function updatePlayer(scene, local, dt) {
  const player = local.player;
  const car = local.roster[local.current];
  const terrain = terrainAt(player.container.x, player.container.y);
  const noFuel = car.fuel <= 0;
  const inp = local.input;
  // AI driver (main.js sets local.aiCmd each frame while an AI mode is on):
  //   'kid'    — DustAutopilot drives this seat; its commands replace the
  //              keyboard's entirely
  //   'assist' — assistant driver: the AI supplies steering only; the player
  //              keeps gas, brakes, handbrake and boost
  const ai = local.aiCmd;
  // aiFull is set by the autopilot each frame: true in kid mode, and in
  // assistant driver mode only during the automatic service errand (the AI
  // takes the pedals to stop at the pump / garage); false otherwise, so the
  // player keeps gas, brakes and handbrake
  const aiFull = !!ai && local.aiFull;

  // car ability (§6.6): cooldown + active-effect timers tick every frame;
  // F (or the touch AB button) fires it when off cooldown
  if (player.abilityCd > 0) player.abilityCd = Math.max(0, player.abilityCd - dt);
  if (player.abilityActive > 0) {
    player.abilityActive = Math.max(0, player.abilityActive - dt);
    // CHARGE grace (§6.6): the moment the burst times out, Boulder gets the
    // damage-immunity window (endCharge grants the same window when solid
    // contact ends it early)
    if (player.abilityActive === 0 && car.ability && car.ability.kind === 'charge') {
      player.chargeGrace = CHARGE_GRACE;
    }
  }
  if (player.chargeGrace > 0) player.chargeGrace = Math.max(0, player.chargeGrace - dt);
  // race-start grace: the GO window where the car phases through everything
  // dynamic so the grid can drive off clean instead of grinding each other
  // apart (the wall clamp is not phase-gated, so walls stay solid)
  if (player.startGrace > 0) player.startGrace = Math.max(0, player.startGrace - dt);
  // corner-jump ramp (§6.4): the launch cooldown and the ramp-flight timer
  // tick every frame; rampFly hitting 0 ends the flight (and with it the
  // unified `flying` flag, which fires the landing nudge below)
  if (player.rampCd > 0) player.rampCd = Math.max(0, player.rampCd - dt);
  if (player.rampFly > 0) player.rampFly = Math.max(0, player.rampFly - dt);
  // The press edge is consumed unconditionally: a press made while the
  // ability is on cooldown (or during grid staging, where the AI holds the
  // pedals) is discarded, never buffered. Buffering used to auto-fire the
  // ability the instant a stale cooldown ended — mashing F kept re-
  // activating it once the skill came back, with no new press.
  const abilityPressed = inp.pressed('ability');
  if (!local.staging && car.ability && abilityPressed && player.abilityCd <= 0) {
    triggerAbility(scene, local, player, car);
  }
  // active-ability visuals: Boulder's charge glows gold, Sparkle's gust a
  // pale lavender, Blaze's flight a pale orange, Mosey's silk ride and
  // Comet's nitro i-frames a soft blue. A ramp-launch flight (§6.4) wears
  // Blaze's orange too — it's the same airborne state, just not an ability
  if (player.abilityActive > 0 && car.ability) {
    player.sprite.setTint(
      car.ability.kind === 'charge' ? 0xffd24a
        : car.ability.kind === 'gust' ? 0xd9b8ff
          : car.ability.kind === 'flight' ? 0xffb37a
            : 0x9adcf0
    );
  } else if (player.rampFly > 0) {
    player.sprite.setTint(0xffb37a);
  } else {
    player.sprite.clearTint();
  }
  // FLIGHT (§9, Blaze): the 3 s airborne arc. A distinct flag rather than an
  // overloading of `phase` — the building pass, the damage immunity and the
  // scale/shadow ramp are flight-only, and silk's 0.45 alpha must not leak
  // into the flight visuals. The landing nudge fires the instant the arc ends.
  // Corner-jump ramp launch (§6.4) joins the same flag: sand immunity, the
  // top-speed bonus, no brake slide / engine braking / handbrake drift,
  // damage-free accel, FLIGHT_DRAG, no skids or dust, crash/spin immunity,
  // phasing and the landing nudge all gate on it for free
  const flying = (player.abilityActive > 0 && car.ability && car.ability.kind === 'flight')
    || player.rampFly > 0;
  if (player.flying && !flying) resolveFlightLanding(scene, local, player);
  player.flying = flying;
  // SILK RIDE phase-through: walls stay solid, everything else is ignored.
  // Flight phases further — the building pass goes too (walls stay solid).
  // The race-start grace joins the same flag: for START_GRACE seconds after
  // GO the car phases through everything dynamic as the grid scatters.
  const silk = player.abilityActive > 0 && car.ability && car.ability.kind === 'silk';
  player.phase = silk || player.ghost || flying || player.startGrace > 0;
  // CHARGE (§6.6, Boulder): a ~1 s unstoppable burst — throttle pinned, no
  // brakes or handbrake, 200% top speed, sand penalties ignored; steering
  // still works. AI traffic and other seats are plowed through; only solid
  // map contact (buildings, parked cars, the fountain, walls) ends the
  // charge, and the endCharge hooks below grant a 0.2 s damage grace
  const charging = player.abilityActive > 0 && car.ability && car.ability.kind === 'charge';
  // GUST surge window (§7, Sparkle): the 1.2 s abilityActive right after
  // firing — top speed and accel pick up the burst multipliers below
  const gusting = player.abilityActive > 0 && car.ability && car.ability.kind === 'gust';
  // DANCE (§14): the fountain party is on. Handling loosens for every seat —
  // the sand penalty lifts and the top-speed cap rises to the car's raw
  // maximum (damage stoppers included, mirroring how CHARGE ignores the
  // terrain). Steering is NOT loosened: §14's 2.5x turn multiplier is gone
  // (§53, user ask 2026-12-18 — dance mode made the car turn "really fast"),
  // so the party corners exactly as free roam. Abilities stay fully usable;
  // AI traffic is untouched.
  const dancing = !!scene.modeInfo && scene.modeInfo.kind === 'dance';
  // Boulder's static scoop (§6.6): the fixed blade rides the nose only while
  // CHARGE is up and is gone the instant the charge ends — no particles
  player.scoop.setVisible(charging);
  // GUST cloud line (§7): the baked skap cloud rides the nose ahead of the
  // car — under the sprite so the tail tucks beneath the hood — and is gone
  // the instant the 1.2 s window ends. A slow breathing wobble keeps the
  // line reading as wind rather than a decal.
  if (gusting) {
    if (!player.gustCloud && scene.textures.exists('gust_cloud')) {
      player.gustCloud = scene.add.image(0, -GUST_CLOUD_OFF, 'gust_cloud');
      player.container.addAt(player.gustCloud, 1); // between shadow and sprite
    }
    if (player.gustCloud) {
      player.gustCloud.setVisible(true);
      player.gustCloud.setScale(
        CAR_BASE_SCALE * (1 + Math.sin(scene.state.elapsed * 9) * 0.05), CAR_BASE_SCALE);
      player.gustCloud.setAlpha(0.85);
    }
  } else if (player.gustCloud) {
    player.gustCloud.setVisible(false);
  }
  // SILK RIDE see-through (§6.6): Mosey's whole car — shadow and all — goes
  // translucent for the duration of the ability; his own seat keeps this
  // softer 0.45 while other players see nothing at all (remote.js §25)
  player.container.setAlpha(silk ? 0.45 : 1);

  // analog axes (touch drive stick) win over binary holds when non-zero, so
  // a thumb-stick can feed proportional steer/throttle while keys/buttons
  // still work exactly as before
  const axisThrottle = inp.axis ? inp.axis('throttleY') : 0;
  const axisSteer = inp.axis ? inp.axis('steerX') : 0;
  let throttle = charging ? 1
    : aiFull ? ai.throttle : (axisThrottle || (inp.down('up') ? 1 : 0) + (inp.down('down') ? -1 : 0));
  const steer = ai ? ai.steer : (axisSteer || (inp.down('right') ? 1 : 0) + (inp.down('left') ? -1 : 0));
  const handbrake = charging ? false : aiFull ? ai.handbrake : inp.down('handbrake');

  // boost: hold SPACE with fuel in the tank and charge in the meter — 40%
  // faster top speed AND acceleration until the meter runs out. The meter
  // only recharges while SPACE is released, so holding it down can't
  // trickle-boost forever. (Kid mode suppresses it — the AI is in control;
  // assistant driver leaves it with the player.)
  const boostHeld = aiFull ? false : inp.down('boost');
  const wantBoost = boostHeld && player.boost > 0 && !noFuel;
  // boost forces the car forward: without this, holding SPACE while coasting
  // just drains the meter while the car slows to a stop
  if (wantBoost && throttle === 0) throttle = 1;

  let maxSpeed = car.maxSpeed;
  let accel = car.accel;
  let grip = car.grip;
  // airborne Blaze skips the sand penalty entirely (§9): dirt never touches
  // a flying car's speed — and neither does it touch a dancer (§14)
  if (terrain === 'sand' && !charging && !flying && !dancing) {
    maxSpeed *= car.sandSpeed;
    grip *= car.sandGrip;
  }
  const dmg = car.damage;
  // DANCE (§14): the party cap is the car's raw maximum — damage stoppers
  // step aside while the music plays (they bite again the moment it stops)
  if (!dancing) {
    maxSpeed *= 1 - dmg * 0.30;
    // the last 10% of the damage bar costs an extra 20% of top speed
    const critical = Phaser.Math.Clamp((dmg - 0.9) / 0.1, 0, 1);
    maxSpeed *= 1 - critical * 0.20;
  }
  // FLIGHT (§9, Blaze): the sky is clean air — terrain and damage never touch
  // a flyer's top speed, and the 30% bonus makes the arc a real escape
  if (flying) maxSpeed = car.maxSpeed * FLIGHT_SPEED_BONUS;
  // CHARGE: 200% of the (already modified) top speed, with a matching accel
  // kick so the burst reaches it well inside the 1 s window
  if (charging) {
    maxSpeed *= 2;
    accel *= 2.2;
  }
  // GUST surge (§7, Sparkle): +35% top speed and +50% accel for the 1.2 s
  // window — no i-frames, no phasing, the gust is not a dash
  if (gusting) {
    maxSpeed *= 1.35;
    accel *= 1.5;
  }

  // engine tone scales against the unboosted top speed, so the pitch doesn't
  // drop the instant boost engages (revs peg at redline while boosting)
  player.effectiveMaxSpeed = maxSpeed;

  if (wantBoost) {
    maxSpeed *= 1.4;
    accel *= 1.4;
    player.boost = Math.max(0, player.boost - dt / 4);   // ~4s per full meter
  } else if (!boostHeld) {
    // passive recharge — 25 s to a full meter by default; Mosey and Boulder
    // carry a faster per-car boostRegen (seconds to full)
    player.boost = Math.min(1, player.boost + dt / (car.boostRegen || 25));
  }
  player.boostActive = wantBoost;
  grip *= 1 - dmg * 0.28;

  const fx = Math.sin(player.heading);
  const fy = -Math.cos(player.heading);
  const rx = Math.cos(player.heading);
  const ry = Math.sin(player.heading);

  let fwd = player.vx * fx + player.vy * fy;
  let lat = player.vx * rx + player.vy * ry;

  // BRAKE SLIDE (Mario Kart style): brake while turning at speed kicks the
  // car into a slide — a lighter brake, a much tighter turning radius and
  // softened lateral grip, so corners take a drifting line instead of a
  // bogged-down one. Release either input and grip comes straight back.
  const sliding = !charging && !flying && player.spin <= 0
    && throttle < 0 && steer !== 0 && fwd > 40;
  player.sliding = sliding;

  if (!noFuel && throttle > 0) {
    // a flyer launches at full acceleration — damage never touches the air
    fwd += accel * (flying ? 1 : 1 - dmg * 0.35) * dt;
  } else if (!noFuel && throttle < 0) {
    if (sliding) {
      // slide brake: light enough that the corner keeps its speed
      if (fwd > 15) fwd -= car.accel * 0.7 * dt;
    } else if (fwd > 15) fwd -= car.accel * 1.6 * dt;
    else fwd -= car.accel * 0.55 * dt;
  }

  // rolling drag (harsher in sand, light drag on the handbrake so drifts
  // carry) — a flyer cuts clean air instead of rolling resistance. The
  // handbrake is lighter than sand (0.7 vs 1.0) so a drift keeps its speed
  // instead of bogging down mid-corner
  let drag = flying ? FLIGHT_DRAG : handbrake ? 0.7 : terrain === 'sand' ? 1.0 : 0.44;
  // coasting above ~10 MPH: the car glides instead of bogging down
  if (throttle === 0 && !handbrake && Math.abs(fwd) > 28.6) drag *= 0.4;
  if (noFuel) drag += 1.6;
  fwd *= Math.exp(-drag * dt);
  if (fwd > maxSpeed) fwd = maxSpeed;
  if (fwd < -maxSpeed * 0.45) fwd = -maxSpeed * 0.45;
  if (noFuel && Math.abs(fwd) < 5) fwd = 0;

  // engine braking while coasting: below ~10 MPH the car slows quickly
  // and eases to a full stop in about a second instead of creeping along
  // (a flyer glides on clean air instead)
  if (throttle === 0 && !flying && Math.abs(fwd) < 28.6) {
    const t = 1 - Math.abs(fwd) / 28.6;
    fwd *= Math.exp(-(0.5 + 2.5 * t) * dt);
    const pull = 16 * t * dt;
    if (fwd > 0) fwd = Math.max(0, fwd - pull);
    else if (fwd < 0) fwd = Math.min(0, fwd + pull);
  }

  // lateral grip: low grip = slide — the brake slide holds under half the
  // grip so the car swings through the corner (still a visible slide — the
  // handbrake drift is lighter still — but firmer than a quarter so the
  // velocity vector realigns with the heading and the corner keeps its
  // speed), and SILK RIDE keeps drifts alive: the lateral decay is softened
  // to a crawl so drifting holds its speed
  const gripUse = sliding ? grip * 0.45
    : handbrake ? grip * 0.10 : grip;
  lat *= Math.exp(-gripUse * (silk ? 0.12 : 1) * dt);

  // Boulder spin-out (§6.6): while the victim is spinning its heading is
  // forced by the spin rate and steering is disabled — the car is out of
  // control. Velocity is recomposed along the rotating heading below, so the
  // car swings out in an arc while it whips around.
  const spinning = player.spin > 0;
  if (spinning) {
    player.spin = Math.max(0, player.spin - dt);
    player.heading += player.spinDir * SPIN_RATE * dt;
    player.steerHold = 0;
  }

  const speedAbs = Math.abs(fwd);
  // HANDBRAKE DRIFT: the rear wheels are locked, so a handbrake turn pivots the
  // car faster than its momentum can follow — the rear steps out. Drive the
  // lateral slide toward a target slip angle OPPOSITE the turn (the velocity
  // lags the heading: oversteer, the rear swinging out) while it is held. The
  // slide builds at HANDBRAKE_SLIDE_RATE and sits at ~HANDBRAKE_SLIP degrees;
  // release the handbrake (or the wheel) and the grip decay above pulls it back
  // in line. Forward motion only — a drift is a forward thing.
  if (handbrake && steer !== 0 && !spinning && !flying && fwd > 30) {
    const slipTarget = -steer * Math.abs(fwd) * Math.tan(HANDBRAKE_SLIP);
    lat += (slipTarget - lat) * Math.min(1, HANDBRAKE_SLIDE_RATE * dt);
  }
  if (speedAbs > 3 && !spinning) {
    const dir = fwd >= 0 ? 1 : -1;
    // the seat's steering-sensitivity slider (HANDLING panel) scales turn
    // authority — 25% for very gentle steering, 200% for razor sharp
    const sens = window.DustHandling ? DustHandling.steer(local.seat) : 1;
    // speed dulls quick steering: above ~90 px/s the turn authority falls to
    // about a half at top speed, so flicking the wheel at speed still bites —
    // the old third floor read as slow (2026-12-18 tuning pass, user ask);
    // holding a direction charges the rest back (below)
    const speedDull = 1 - 0.5 * Phaser.Math.Clamp((speedAbs - 90) / 240, 0, 1);
    // ...but holding one direction charges a grip bonus: it starts ramping
    // after ~0.15s and is full after ~0.75s, restoring full turn rate —
    // a sustained hold still carves a sharp corner even at speed. Release or
    // flip direction and the charge drops instantly. Same-DIRECTION, not same
    // VALUE: analog axes (touchstick tremor, gamepad stick noise, the AI
    // fold) jitter every frame, and the float-equality gate this used to be
    // never re-satisfies under them — starved charge, dulled steering at
    // speed (ping-35e008 / ping-f9201e). Binary holds (-1/0/1) behave
    // identically under either gate.
    if (steer !== 0 && steer * player.lastSteer > 0) {
      player.steerHold = Math.min(1.25, player.steerHold + dt);
    } else {
      player.steerHold = 0;
    }
    player.lastSteer = steer;
    const charge = Phaser.Math.Clamp((player.steerHold - 0.15) / 0.6, 0, 1);
    // lerp from the dulled rate to 1.0 (never sharper than the old constant);
    // SILK RIDE corners at the full turn rate — no speed dulling at all.
    // The brake slide multiplies turn authority: a tighter turning radius
    // than steering alone can give at any speed — a boost, not a spin.
    // The handbrake adds HANDBRAKE_TURN on top: locking the rear lets the
    // nose pivot sharper than grip alone — the drift's rotation, not just its
    // slide. DANCE used to add its own 2.5x here (§14: "the floor is greased")
    // — removed by user ask 2026-12-18 (§53): steering reads exactly as in
    // free roam while the party is up.
    const turnMul = (silk ? 1 : speedDull + charge * (1 - speedDull))
      * (sliding ? 1.25 : 1)
      * (handbrake ? HANDBRAKE_TURN : 1);
    player.heading += steer * car.turn * sens * Math.min(1, speedAbs / 90) * turnMul * dir * dt;
  } else {
    player.steerHold = 0;
  }

  // recompose velocity along the (slightly) updated heading basis
  const nfx = Math.sin(player.heading);
  const nfy = -Math.cos(player.heading);
  const nrx = Math.cos(player.heading);
  const nry = Math.sin(player.heading);
  player.vx = nfx * fwd + nrx * lat;
  player.vy = nfy * fwd + nry * lat;

  player.container.x += player.vx * dt;
  player.container.y += player.vy * dt;
  // GUST push (§7): the wind shoves the car at the position level with the
  // same decaying impulse traffic takes from a cannon knock — a velocity
  // impulse would be swallowed by grip, and a forward bump would slip past
  // the maxSpeed clamp
  if (player.gkx || player.gky) {
    player.container.x += player.gkx * dt;
    player.container.y += player.gky * dt;
    const gkDecay = Math.exp(-3.5 * dt);
    player.gkx *= gkDecay;
    player.gky *= gkDecay;
  }
  player.container.rotation = player.heading;

  // CORNER-JUMP RAMP (§6.4): a grounded car rolling over a launch pad with
  // speed flies off for RAMPS_FLY_DUR seconds in the direction it's already
  // travelling — a momentum launch, no re-aim, and steering stays live
  // (flying above gates the steering/brake paths). Per-car RAMPS_CD cooldown;
  // AI traffic ignores ramps entirely. Walls stay solid (clampToWorld below);
  // everything else is phased through while rampFly > 0
  if (player.rampCd <= 0 && player.rampFly <= 0 && !player.flying && RAMPS) {
    for (let ri = 0; ri < RAMPS.length; ri++) {
      const r = RAMPS[ri];
      // footprint trigger (§27): the pad is a rotated strip, not a circle —
      // project the offset onto the strip's axis (along) and across it, and
      // compare against the half-extents plus the trigger grace
      const rdx = player.container.x - r.x;
      const rdy = player.container.y - r.y;
      const ra = r.angle || 0;
      const along = rdx * Math.cos(ra) + rdy * Math.sin(ra);
      const across = -rdx * Math.sin(ra) + rdy * Math.cos(ra);
      if (Math.abs(along) > RAMPS_HALF_L + RAMPS_TRIGGER_PAD) continue;
      if (Math.abs(across) > RAMPS_HALF_W + RAMPS_TRIGGER_PAD) continue;
      // hidden-geometry clip (ping-77c705): skip the pad where a band hides
      // it — the trigger stays silent on the asphalt above the tucked-under
      // stretch, while the sand side of the mouth still catches
      if (rampHidden(RAMPS_CLIPS[ri], player.container.x, player.container.y)) continue;
      const rampSpeed = Math.hypot(player.vx, player.vy);
      if (rampSpeed <= RAMPS_MIN_SPEED) continue;
      player.rampFly = RAMPS_FLY_DUR;
      player.rampCd = RAMPS_CD;
      // momentum kick: along the current heading, at least RAMPS_KICK_MIN —
      // the pad adds speed but never picks the direction
      const kick = Math.max(rampSpeed * RAMPS_KICK_MULT, RAMPS_KICK_MIN);
      player.vx = Math.sin(player.heading) * kick;
      player.vy = -Math.cos(player.heading) * kick;
      // airborne for the rest of this frame too: the collision block below
      // (and every damage path reading player.flying / player.phase) treats
      // the car as above the road from the launch frame on
      player.flying = true;
      player.phase = true;
      if (scene.showPopup) scene.showPopup('JUMP!', local.seat);
      if (window.DustAudio && DustAudio.whoosh) DustAudio.whoosh();
      break;
    }
  }

  // fuel burn
  if (!noFuel && (throttle !== 0 || speedAbs > 25)) {
    const burn = car.fuelDrain * dt * (0.25 + 0.75 * Math.abs(throttle) + 0.15 * (speedAbs / Math.max(1, maxSpeed)));
    car.fuel = Math.max(0, car.fuel - burn);
  }
  if (car.fuel <= 0 && !player.outOfFuelShown) {
    player.outOfFuelShown = true;
    if (scene.showPopup) scene.showPopup('OUT OF FUEL — coast to the gas station', local.seat);
    scene.cameraFor(local.seat).shake(140, 0.003);
  }
  if (car.fuel > 0.02) player.outOfFuelShown = false;

  if (player.crashCooldown > 0) player.crashCooldown -= dt;

  collideBuildings(scene, local, player);
  collideGatePosts(scene, local, player);
  collideFountain(scene, local, player);
  collideCars(scene, local);
  clampToWorld(scene, local, player);

  player.speed = Math.hypot(player.vx, player.vy);
  player.terrain = terrain;
  player.drifting = Math.abs(lat) > 38 || (handbrake && player.speed > 55) || sliding;
  // GUST visuals (§7): pale lavender wind streaks fanning out ahead of
  // Sparkle for the 0.4 s surge window
  if (gusting && scene.gustStreaks) {
    const gfx = Math.sin(player.heading);
    const gfy = -Math.cos(player.heading);
    scene.gustStreaks.emitParticleAt(
      player.container.x + gfx * (player.radius + 10),
      player.container.y + gfy * (player.radius + 10),
      2
    );
  }
  // FLIGHT visuals (§9): the sprite scales 1 -> 1.25 -> 1 across the arc
  // (0.4 s climb, 2.2 s cruise, 0.4 s settle) and the ground shadow detaches,
  // shrinks and fades with altitude — scale + shadow separation sells
  // altitude better than a tint alone. Blaze's 3 s ability arc and the 1.5 s
  // ramp launch (§6.4) share the envelope, scaled to their own duration.
  if (flying) {
    const blazeFlight = car.ability && car.ability.kind === 'flight'
      && player.abilityActive > 0;
    const flyDur = blazeFlight ? car.ability.dur : RAMPS_FLY_DUR;
    // elapsed since takeoff: Blaze's arc counts down abilityActive, the ramp
    // flight counts down rampFly — both start at their duration
    const t = Math.max(0, flyDur
      - (blazeFlight ? player.abilityActive : player.rampFly));
    const climb = Math.min(0.4, flyDur * 0.25);
    const lift = t < climb ? t / climb
      : t < flyDur - climb ? 1
        : Math.max(0, (flyDur - t) / climb);
    player.sprite.setScale(CAR_BASE_SCALE * (1 + 0.25 * lift));
    // FLIGHT wings (§9): the baked skap wing pair rides under the sprite,
    // centred on the car (its geometry straddles the origin) so the tips
    // reach one car-width past the half-width body on each side — gone the
    // instant the arc ends, and Blaze-only: a ramp launch is a jump, not a
    // flight ability. A slow span pulse reads as a flap without moving the
    // hitbox.
    if (blazeFlight) {
      if (!player.wings && scene.textures.exists('blaze_wings')) {
        player.wings = scene.add.image(0, 0, 'blaze_wings');
        player.container.addAt(player.wings, 1); // between shadow and sprite
      }
      if (player.wings) {
        player.wings.setVisible(true);
        player.wings.setScale(
          CAR_BASE_SCALE * (1 + Math.sin(t * 13) * 0.05), CAR_BASE_SCALE);
      }
    }
    // the shadow detaches: it keeps a fixed world-space offset (down-and-
    // right, as if lit from the upper left) while shrinking and fading with
    // altitude. The shadow is a child of the rotating container, so its
    // orientation AND its offset are counter-rotated back into local space
    const th = player.container.rotation;
    const cos = Math.cos(th), sin = Math.sin(th);
    const wx = 1 + lift * 9;
    const wy = 3 + lift * 13;
    player.shadow.rotation = -th;
    player.shadow.x = wx * cos + wy * sin;
    player.shadow.y = -wx * sin + wy * cos;
    player.shadow.setScale(1 - lift * 0.35);
    player.shadow.setAlpha(0.20 * (1 - lift * 0.65));
  } else {
    // Back on the ground: sprite scale and wings snap home, and the contact
    // shadow rides a modest sun rake (§39): the sun sits upper-left, so the
    // ellipse is pulled a couple of pixels down-and-right — enough to read
    // as raked light, little enough to keep the racing line readable. The
    // offset is world-space, counter-rotated into the spinning container's
    // local space (the same pattern as the flight shadow above); FX off
    // tucks it back to the classic position.
    if (player.sprite.scale !== CAR_BASE_SCALE || player.wings) {
      player.sprite.setScale(CAR_BASE_SCALE);
      if (player.wings) player.wings.setVisible(false);
    }
    const th = player.container.rotation;
    const cos = Math.cos(th), sin = Math.sin(th);
    const rake = window.DVFX && DVFX.enabled() ? 2 : 0;
    const wx = 1 + SUN_RAKE.x * rake;
    const wy = 3 + SUN_RAKE.y * rake;
    player.shadow.rotation = -th;
    player.shadow.x = wx * cos + wy * sin;
    player.shadow.y = -wx * sin + wy * cos;
    player.shadow.setScale(1);
    player.shadow.setAlpha(0.2);
  }
  carEffects(scene, player, car, terrain, handbrake, dt);
}

function carEffects(scene, player, car, terrain, handbrake, dt) {
  const speed = player.speed;
  // a flying Blaze leaves no rubber on the ground (§9) — skids and sand dust
  // stay put while the car is airborne; boost flames and engine smoke carry on
  const airborne = player.flying;
  const slipping = (handbrake || player.sliding) && speed > 45 && !airborne;

  if (!airborne && (slipping || player.drifting)) {
    player.skidTimer -= dt;
    if (player.skidTimer <= 0) {
      player.skidTimer = 0.035;
      const bx = -Math.sin(player.heading);
      const by = Math.cos(player.heading);
      const rx = Math.cos(player.heading);
      const ry = Math.sin(player.heading);
      for (const side of [-1, 1]) {
        const mx = player.container.x + bx * 12 + rx * 7 * side;
        const my = player.container.y + by * 12 + ry * 7 * side;
        const mark = scene.add.image(mx, my, 'skid').setDepth(1).setAlpha(0.5).setRotation(player.heading);
        scene.skids.push(mark);
      }
      while (scene.skids.length > 260) {
        const old = scene.skids.shift();
        old.destroy();
      }
    }
  }

  for (let i = scene.skids.length - 1; i >= 0; i--) {
    const m = scene.skids[i];
    m.alpha -= dt * 0.05;
    if (m.alpha <= 0.02) {
      m.destroy();
      scene.skids.splice(i, 1);
    }
  }

  player.dustTimer -= dt;
  const dusty = (terrain === 'sand' && speed > 30) || player.drifting || slipping;
  if (dusty && player.dustTimer <= 0 && scene.dust) {
    player.dustTimer = 0.05;
    const bx = -Math.sin(player.heading);
    const by = Math.cos(player.heading);
    scene.dust.emitParticleAt(player.container.x + bx * 15, player.container.y + by * 15, 1);
  }

  // §39: exhaust puff — faint grit off the tailpipe. Slow and visible at
  // idle, quick and thin at speed. FX-gated (js/fx.js); the terrain-driven
  // sand plume above stays as it is.
  player.puffTimer -= dt;
  if (!airborne && player.puffTimer <= 0 && scene.exhaustPuff &&
      window.DVFX && DVFX.enabled()) {
    player.puffTimer = speed < 60 ? 0.2 : 0.085;
    const bx = -Math.sin(player.heading);
    const by = Math.cos(player.heading);
    scene.exhaustPuff.emitParticleAt(
      player.container.x + bx * 16, player.container.y + by * 16,
      speed < 60 ? 1 : 2);
  }

  // boost thruster flames: burst trailing behind the car, tinted to the car's
  // own body colour (scene.flameFor caches one emitter per colour)
  if (player.boostActive && scene.flames) {
    const fb = -Math.sin(player.heading);
    const fby = Math.cos(player.heading);
    scene.flameFor(car.color).emitParticleAt(
      player.container.x + fb * 17,
      player.container.y + fby * 17,
      speed > 180 ? 2 : 1
    );
  }

  const outOfFuel = car.fuel <= 0 && speed > 8;
  // Damage smoke ramps up with the damage bar: a thin wisp from ~25%
  // damage, a thick continuous plume by 100%. This replaces the old
  // tier-based scratch graphics (no more lines/ticks on the car body).
  const damaged = car.damage > 0.25;
  if (outOfFuel || damaged) {
    player.smokeTimer -= dt;
    if (player.smokeTimer <= 0) {
      const t = Math.min(1, Math.max(0, (car.damage - 0.25) / 0.75));
      player.smokeTimer = outOfFuel ? 0.11 : 0.32 - 0.2 * t;
      const sx = player.container.x - Math.sin(player.heading) * 15;
      const sy = player.container.y + Math.cos(player.heading) * 15;
      if (damaged) {
        scene.damageSmoke.emitParticleAt(sx, sy, 1 + Math.round(t * 3));
      }
      if (outOfFuel) {
        scene.smoke.emitParticleAt(sx, sy, 1);
      }
    }
  }
}

// ---------------------------------------------------------------- collisions

function isInvulnerable(local, player) {
  const ab = local.roster[local.current].ability;
  if (!(player.abilityActive > 0) || !ab) return false;
  // Comet NITRO: i-frames for the 0.3 s window right after the dash.
  // Boulder's CHARGE is not an i-frame state — he plows through cars, and
  // the 0.2 s window right after the burst ends is handled separately
  // (player.chargeGrace, checked in crash).
  return ab.kind === 'nitro';
}

// CHARGE interrupt (§6.6): solid map contact — buildings, the fountain basin,
// parked cars, the map walls — ends Boulder's charge. AI traffic and other
// seats are plowed through instead (collideCars / collideLocals). The ending
// collision grants a 0.2 s crash-damage grace so the burst doesn't end with
// damage on top; knockback and sound still play out as normal.
function endCharge(scene, local, player) {
  if (player.abilityActive <= 0) return;
  const car = local.roster[local.current];
  if (!car.ability || car.ability.kind !== 'charge') return;
  player.abilityActive = 0;
  player.chargeGrace = CHARGE_GRACE;
  if (scene.cameraFor) scene.cameraFor(local.seat).shake(70, 0.004);
}

// §47: width-scaled impact effects — Blaze is half the width of the rest of
// the roster (CAR_HALF), so its crash gets a half-size burst + flash instead
// of the wide one baked for a full-width body. The particle size lives in
// the emitter's eased scale op (start/end): easedValueEmit copies them into
// each particle's own data at emit time, so scaling the op, emitting, and
// restoring right after leaves particles already in flight at their
// original size. The halo twin (js/main.js addHaloTwin) scales alongside.
function scaleParticleBurst(emitter, k) {
  const saved = [];
  for (const em of [emitter, emitter.haloTwin]) {
    if (!em || !em.ops) continue;
    const op = em.ops.scaleX;
    saved.push([op, op.start, op.end]);
    op.start *= k;
    op.end *= k;
  }
  return () => {
    for (const [op, s, e] of saved) { op.start = s; op.end = e; }
  };
}

function crash(scene, local, player, impact, ix, iy) {
  // FLIGHT (§9, Blaze): a flying car takes no crash damage from any path —
  // buildings, parked cars, traffic, seats, cannon hits and the map walls
  // (the wall clamp in clampToWorld still holds position; only the damage
  // and the sound are suppressed while airborne)
  if (player.flying) return;
  if (player.crashCooldown > 0) return;
  player.crashCooldown = 0.45;
  const car = local.roster[local.current];
  if (window.DustAudio) DustAudio.crash(impact, { carKey: car.key });
  // §47: the impact effect scales with the car's own width — a half-width
  // Blaze gets a half-size crunch instead of the wide full-body one
  const widthScale = carHalf(car.key).hw / CAR_HALF_DEFAULT.hw;
  // NITRO i-frames (§6.6): Comet takes no crash damage inside the 0.3 s
  // dash window — the crunch still plays, the damage bar doesn't move.
  // CHARGE grace (§6.6): same treatment for the 0.2 s window right after
  // Boulder's burst ends — the collision that ended the charge doesn't
  // land damage on top of the plow-through.
  if (isInvulnerable(local, player) || player.chargeGrace > 0) {
    const cx0 = ix === undefined ? player.container.x : ix;
    const cy0 = iy === undefined ? player.container.y : iy;
    if (scene.crashBurst) {
      const undo = scaleParticleBurst(scene.crashBurst, widthScale);
      scene.crashBurst.emitParticleAt(cx0, cy0, 4);
      undo();
    }
    return;
  }
  const dmg = Math.min(0.22, (impact / 2000) * car.damageMult);
  if (dmg < 0.005) return;
  car.damage = Math.min(1, car.damage + dmg);
  const cx = ix === undefined ? player.container.x : ix;
  const cy = iy === undefined ? player.container.y : iy;
  if (scene.crashBurst) {
    const undo = scaleParticleBurst(scene.crashBurst, widthScale);
    scene.crashBurst.emitParticleAt(cx, cy, 10);
    undo();
  }
  // §39 desert-noir juice: the crash already shakes the camera and crunches —
  // a spark shower + a warm flash sell the hit (FX-gated; the bystander relay
  // in main.js onNetCrash carries the same pair)
  if (window.DVFX && DVFX.enabled()) {
    if (scene.blastBurst) {
      const undoB = scaleParticleBurst(scene.blastBurst, widthScale);
      scene.blastBurst.emitParticleAt(cx, cy, 6);
      undoB();
    }
    if (scene.spawnFlash) scene.spawnFlash(cx, cy, undefined, widthScale);
  }
  scene.cameraFor(local.seat).shake(90, Math.min(0.008, 0.002 + dmg * 0.03));
  if (dmg > 0.05 && scene.showPopup) scene.showPopup('CRUNCH!', local.seat);
}

// Boulder spin-out (§6.6): put a car into a spin. The direction is the sign
// of the impact's tangential component — the car rolls away from the side it
// was struck on. Idempotent: re-applying just resets the timer, so a local
// collideLocals spin and the server's relayed spin never stack into a longer
// (or doubled-rate) whip.
function applySpin(player, shooterX, shooterY) {
  // FLIGHT (§9, Blaze): a flying car can't be spun out — the wind of a cannon
  // or a charging bumper passes under it
  if (player.flying) return;
  const nx = player.container.x - shooterX;
  const ny = player.container.y - shooterY;
  const cross = nx * (player.vy || 0) - ny * (player.vx || 0);
  player.spin = SPIN_TIME;
  player.spinDir = cross >= 0 ? 1 : -1;
}

// ---------------------------------------------------------------- abilities

// Fire the current car's ability (§6.6). Called from updatePlayer on the
// F / touch-AB press edge; everything here is client-local physics — the
// server only ever sees the `ab` flag in the state sync.
function triggerAbility(scene, local, player, car) {
  const ab = car.ability;
  if (!ab || player.abilityCd > 0) return;
  player.abilityCd = ab.cd;
  player.abilityCdMax = ab.cd;
  const fx = Math.sin(player.heading);
  const fy = -Math.cos(player.heading);

  if (ab.kind === 'nitro') {
    nitroDash(scene, local, player, fx, fy);
    // the dash grants brief invulnerability (0.3 s): no crash damage, no
    // cannon damage/knockback — the blue flash marks the i-frame window
    player.abilityActive = 0.3;
  } else if (ab.kind === 'silk' || ab.kind === 'charge') {
    player.abilityActive = ab.dur;
    if (scene.showPopup) scene.showPopup(ab.name + '!', local.seat);
    // §13: the two state abilities that had no fire sound — silk shimmers,
    // charge rumbles; remote clients hear them via the ab flag transition
    if (window.DustAudio) {
      if (ab.kind === 'silk' && DustAudio.shimmer) DustAudio.shimmer();
      else if (ab.kind === 'charge' && DustAudio.rumble) DustAudio.rumble();
    }
  } else if (ab.kind === 'flight') {
    // FLIGHT (§9, Blaze): the 3 s airborne arc starts now — updatePlayer's
    // flying flag gates the building pass, every damage path and the
    // scale/shadow ramp. Presses made mid-flight hit the 7 s cooldown and are
    // discarded (the press edge is consumed, never buffered)
    player.abilityActive = ab.dur;
    if (scene.showPopup) scene.showPopup(ab.name + '!', local.seat);
    if (window.DustAudio && DustAudio.whoosh) DustAudio.whoosh();
  } else if (ab.kind === 'cannon') {
    spawnProjectile(scene, local, player, fx, fy);
  } else if (ab.kind === 'gust') {
    gustBurst(scene, local, player, fx, fy);
  }
}

// NITRO — Comet's ~96 px forward teleport. Dashes through cars and objects:
// if the landing spot overlaps a small object the car lands just past its
// far side; if it lands inside a building it backs out to just in front of
// the near edge. Map walls hard-stop the dash. The caller grants 0.3 s of
// i-frames on top of the dash.
function nitroDash(scene, local, player, fx, fy) {
  // the whoosh plays the instant the dash fires (§6.6)
  if (window.DustAudio && DustAudio.whoosh) DustAudio.whoosh();
  const DASH = 96;
  const min = WORLD.wall + 14;
  const maxX = WORLD.width - WORLD.wall - 14;
  const maxY = WORLD.height - WORLD.wall - 14;
  let dist = DASH;
  // wall clamp: never end inside or beyond a wall
  if (fx < -0.001) dist = Math.min(dist, Math.max(0, (player.container.x - min) / -fx));
  else if (fx > 0.001) dist = Math.min(dist, Math.max(0, (maxX - player.container.x) / fx));
  if (fy < -0.001) dist = Math.min(dist, Math.max(0, (player.container.y - min) / -fy));
  else if (fy > 0.001) dist = Math.min(dist, Math.max(0, (maxY - player.container.y) / fy));

  let ex = player.container.x + fx * dist;
  let ey = player.container.y + fy * dist;

  // small objects (parked cars, traffic, other players): land past the far side
  const objs = [];
  for (const p of scene.parked) objs.push({ x: p.x, y: p.y, r: p.radius + 6 });
  for (const t of (scene.state.multiplayer ? [] : scene.traffic)) {
    objs.push({ x: t.container.x, y: t.container.y, r: 20 });
  }
  if (scene.remotes && scene.remotes.playerList) {
    for (const rp of scene.remotes.playerList()) objs.push({ x: rp.x, y: rp.y, r: 20 });
  }
  if (scene.remotes && scene.remotes.aiDots) {
    for (const ra of scene.remotes.aiDots()) objs.push({ x: ra.x, y: ra.y, r: 20 });
  }
  for (const o of objs) {
    if (Math.hypot(ex - o.x, ey - o.y) < o.r + player.radius) {
      ex = o.x + fx * (o.r + player.radius + 4);
      ey = o.y + fy * (o.r + player.radius + 4);
    }
  }

  // buildings: if the landing point is inside (or deep in) one, walk back
  // along the dash line until just in front of the near edge
  for (const b of BUILDINGS) {
    const left = b.x - b.w / 2 - player.radius;
    const right = b.x + b.w / 2 + player.radius;
    const top = b.y - b.h / 2 - player.radius;
    const bottom = b.y + b.h / 2 + player.radius;
    if (ex < left || ex > right || ey < top || ey > bottom) continue;
    let t = dist;
    while (t > 0) {
      const px = player.container.x + fx * t;
      const py = player.container.y + fy * t;
      if (px < left || px > right || py < top || py > bottom) break;
      t -= 4;
    }
    ex = player.container.x + fx * Math.max(0, t);
    ey = player.container.y + fy * Math.max(0, t);
  }

  // re-clamp after the object/building adjustments
  ex = Phaser.Math.Clamp(ex, min, maxX);
  ey = Phaser.Math.Clamp(ey, min, maxY);

  if (scene.dust) {
    scene.dust.emitParticleAt(player.container.x - fx * 12, player.container.y - fy * 12, 6);
    scene.dust.emitParticleAt(ex, ey, 6);
  }
  player.container.x = ex;
  player.container.y = ey;
  if (scene.cameraFor) scene.cameraFor(local.seat).shake(60, 0.002);
  if (scene.showPopup) scene.showPopup('NITRO!', local.seat);
}

// FLIGHT landing (§9, Blaze): the instant the 3 s arc ends the car is back on
// the ground — if the landing spot overlaps a building, the fountain basin, a
// parked car, traffic or the other seat, walk it out past the near edge (or
// the far side, for the small objects) exactly like nitroDash's landing
// resolution. No crash damage from the nudge: the car touched down, it didn't
// collide. The world clamp runs later in the same frame, so nothing can end
// up inside a wall either.
function resolveFlightLanding(scene, local, player) {
  // buildings: shortest push out of the rectangle, to just past the near edge
  for (const b of BUILDINGS) {
    const left = b.x - b.w / 2;
    const top = b.y - b.h / 2;
    const nx = Phaser.Math.Clamp(player.container.x, left, left + b.w);
    const ny = Phaser.Math.Clamp(player.container.y, top, top + b.h);
    let dx = player.container.x - nx;
    let dy = player.container.y - ny;
    let d = Math.hypot(dx, dy);
    if (d >= player.radius) continue;
    if (d === 0) {
      // dead centre of the slab: exit along the shallowest axis
      const toL = player.container.x - left;
      const toR = left + b.w - player.container.x;
      const toT = player.container.y - top;
      const toB = top + b.h - player.container.y;
      const m = Math.min(toL, toR, toT, toB);
      if (m === toL) { dx = -1; dy = 0; }
      else if (m === toR) { dx = 1; dy = 0; }
      else if (m === toT) { dx = 0; dy = -1; }
      else { dx = 0; dy = 1; }
      d = 1;
    }
    player.container.x = nx + (dx / d) * (player.radius + 2);
    player.container.y = ny + (dy / d) * (player.radius + 2);
  }
  // fountain basin: circular push-out, just past the rim
  const fdx = player.container.x - FOUNTAIN.x;
  const fdy = player.container.y - FOUNTAIN.y;
  const fd = Math.hypot(fdx, fdy);
  const frr = FOUNTAIN.r + player.radius + 2;
  if (fd < frr) {
    const ux = fd === 0 ? 1 : fdx / fd;
    const uy = fd === 0 ? 0 : fdy / fd;
    player.container.x = FOUNTAIN.x + ux * frr;
    player.container.y = FOUNTAIN.y + uy * frr;
  }
  // small objects (parked cars, traffic, other seats): land just past the far
  // side, same object set and radii as nitroDash
  const objs = [];
  for (const p of scene.parked) objs.push({ x: p.x, y: p.y, r: p.radius + 6 });
  for (const t of (scene.state.multiplayer ? [] : scene.traffic)) {
    objs.push({ x: t.container.x, y: t.container.y, r: 20 });
  }
  if (scene.remotes && scene.remotes.playerList) {
    for (const rp of scene.remotes.playerList()) objs.push({ x: rp.x, y: rp.y, r: 20 });
  }
  if (scene.remotes && scene.remotes.aiDots) {
    for (const ra of scene.remotes.aiDots()) objs.push({ x: ra.x, y: ra.y, r: 20 });
  }
  for (const o of objs) {
    const dx = player.container.x - o.x;
    const dy = player.container.y - o.y;
    const d = Math.hypot(dx, dy);
    const rr = o.r + player.radius + 4;
    if (d >= rr || d === 0) continue;
    player.container.x = o.x + (dx / d) * rr;
    player.container.y = o.y + (dy / d) * rr;
  }
}

// CANNON — Ridge's projectile: 600 px/s, 240 px range or first car hit. The
// shell is 5x the old size; its hitbox is the shell itself (shell radius +
// car radius, 34 px) so it bursts the moment it visibly reaches a car. The
// blast is a compact cannon-sized pop (§6.6 rework): only cars whose centre
// is within BLAST_R of the burst point take damage — the shell detonates
// within 34 px of whatever it struck, so the hit always lands, but nothing
// further out is touched.
const SHELL_R = 20;
const BLAST_R = 40;     // explosion radius ≈ the shell's own footprint
// cannon knockback impulse (px/s on the decaying gk field; total shove ≈
// CANNON_KNOCK/3.5 px). ping-b6aad4: raised 120 -> 240 so a hit actually
// throws the car back (~34 px -> ~68 px); mirrors the server's CANNON_KNOCK
const CANNON_KNOCK = 240;

function spawnProjectile(scene, local, player, fx, fy) {
  const sx = player.container.x + fx * 20;
  const sy = player.container.y + fy * 20;
  const img = scene.add.circle(sx, sy, SHELL_R, 0xffa030).setDepth(9);
  scene.projectiles.push({
    img, x: sx, y: sy,
    vx: fx * 600, vy: fy * 600,
    travelled: 0, range: 240,
    owner: local,
  });
  // shell sync (§6.6): tell the server so every other client can draw this
  // shell in flight — without it only the shooter ever saw the projectile
  const net = local.net;
  if (net && net.sendShot) net.sendShot(sx, sy, fx * 600, fy * 600);
  if (scene.showPopup) scene.showPopup('CANNON!', local.seat);
  // §13: the firing crack — remote clients hear it on the 'shot' relay
  if (window.DustAudio && DustAudio.crack) DustAudio.crack();
}

// A remote shooter's shell (§6.6): purely visual — this client never decides
// where it bursts. The shooter's own sim runs the real projectile (hit test +
// detonate + blast relay); this copy just flies the synced path and fades out
// at range/wall.
function spawnVisualShell(scene, x, y, vx, vy) {
  if (!scene.projectiles) return;
  const img = scene.add.circle(x, y, SHELL_R, 0xffa030).setDepth(9);
  scene.projectiles.push({
    img, x, y, vx, vy, travelled: 0, range: 240,
    visual: true,
  });
}

function updateProjectiles(scene, dt) {
  const list = scene.projectiles;
  if (!list || !list.length) return;
  const min = WORLD.wall + 6;
  for (let i = list.length - 1; i >= 0; i--) {
    const pr = list[i];
    pr.x += pr.vx * dt;
    pr.y += pr.vy * dt;
    pr.travelled += Math.hypot(pr.vx, pr.vy) * dt;
    pr.img.setPosition(pr.x, pr.y);
    if (scene.flames) scene.flames.emitParticleAt(pr.x, pr.y, 1);

    // a synced shell from a remote shooter is cosmetic: fly the synced path
    // and fade out at range/wall — the real burst happens on the shooter's
    // client and reaches this one as a relayed blast
    if (pr.visual) {
      if (pr.travelled >= pr.range
          || pr.x < min || pr.x > WORLD.width - min
          || pr.y < min || pr.y > WORLD.height - min) {
        pr.img.destroy();
        list.splice(i, 1);
      }
      continue;
    }

    let hit = pr.travelled >= pr.range;
    // first car hit: the other local seats, remote players, and AI traffic —
    // the shooter never hits himself. In multiplayer the AI cars are the
    // server-owned ones (rendered via the remote manager); offline they're
    // the local traffic list.
    // hitbox = the shell itself: shell radius + target radius (cars are 14)
    if (!hit) {
      for (const local of scene.locals) {
        if (local === pr.owner) continue;
        const p = local.player;
        if (Math.hypot(p.container.x - pr.x, p.container.y - pr.y) < p.radius + SHELL_R) {
          hit = true;
          break;
        }
      }
    }
    if (!hit && scene.remotes && scene.remotes.playerList) {
      for (const rp of scene.remotes.playerList()) {
        if (Math.hypot(rp.x - pr.x, rp.y - pr.y) < 14 + SHELL_R) {
          hit = true;
          break;
        }
      }
    }
    if (!hit && scene.remotes && scene.remotes.aiDots) {
      for (const ra of scene.remotes.aiDots()) {
        if (Math.hypot(ra.x - pr.x, ra.y - pr.y) < 14 + SHELL_R) {
          hit = true;
          break;
        }
      }
    }
    if (!hit && !scene.state.multiplayer && scene.traffic) {
      for (const t of scene.traffic) {
        if (Math.hypot(t.container.x - pr.x, t.container.y - pr.y) < 14 + SHELL_R) {
          hit = true;
          break;
        }
      }
    }
    // map walls absorb the shell
    if (pr.x < min || pr.x > WORLD.width - min || pr.y < min || pr.y > WORLD.height - min) hit = true;

    if (hit) {
      pr.img.destroy();
      list.splice(i, 1);
      detonate(scene, pr.x, pr.y, pr.owner);
    }
  }
}

// The shell's explosion visual (§6.6): a hot flash ring plus a spark and
// fire burst at the impact point. The shooter calls it at detonate time and
// every other client calls it on the relayed blast (onNetBlast), so all of
// them see the same pop where the ball actually burst.
function blastBurstFx(scene, x, y) {
  if (scene.blastBurst) scene.blastBurst.emitParticleAt(x, y, 28);
  if (scene.flames) scene.flames.emitParticleAt(x, y, 12);
  const flash = scene.add.circle(x, y, 12, 0xffd24a, 0.85).setDepth(9);
  scene.tweens.add({
    targets: flash,
    scale: 3.4,
    alpha: 0,
    duration: 240,
    ease: 'Cubic.easeOut',
    onComplete: () => flash.destroy(),
  });
}

// The shell burst: particles now, and a relay to the server so every client
// (shooter included) applies damage/knockback to its own car — damage stays
// client-owned, the server only carries the event. The relay goes out on the
// firing seat's own net client (scene has no net of its own).
function detonate(scene, x, y, owner) {
  blastBurstFx(scene, x, y);
  // §13: the burst's deep boom — the shooter hears it here; every other
  // client hears it on the relayed 'blast' (onNetBlast)
  if (window.DustAudio && DustAudio.boom) DustAudio.boom();
  // Relay only when the blast actually goes out: the net client object
  // exists in both modes, so offline (or mid-disconnect) the send would be
  // silently dropped — applyBlast covers that case instead.
  const net = owner && owner.net;
  if (net && net.sendBlast && net.sendBlast(x, y)) return;
  // Offline there is no relay: apply the blast directly. The shooter is
  // skipped via ownerLocal, every other seat takes the hit like in
  // multiplayer, and offline AI traffic eats it too — in multiplayer the
  // server damages its own AI cars inside handle_blast.
  applyBlast(scene, x, y, null, owner);
}

// A relayed blast landed: damage + knockback for every local seat inside
// BLAST_R — the compact, cannon-sized pop (§6.6 rework): the burst only hurts
// what the ball actually touched, not a huge area. A charging Boulder is
// immune (only solid contact stops the burst); Comet's nitro i-frames block
// it too; Mosey (silk) takes the damage but never the knockback. Offline AI
// traffic in range is hit directly as well.
function applyBlast(scene, x, y, byId, ownerLocal) {
  for (const local of scene.locals) {
    const p = local.player;
    const car = local.roster[local.current];
    if (local === ownerLocal) continue; // shooter, offline (no net ids)
    if (byId && local.net && local.net.playerId === byId) continue; // shooter
    const d = Math.hypot(p.container.x - x, p.container.y - y);
    if (d > BLAST_R) continue;
    const active = p.abilityActive > 0;
    const kind = car.ability ? car.ability.kind : null;
    // cannon can't touch a charging Boulder, Comet's nitro i-frames block it
    // too — only solid contact stops the charge — a flying Blaze is over
    // the top of everything (§9) and a car airborne on a ramp launch too
    // (§6.4)
    if (p.rampFly > 0) continue;
    if (active && (kind === 'nitro' || kind === 'charge' || kind === 'flight')) continue;
    car.damage = Math.min(1, car.damage + 0.22);
    if (!(active && kind === 'silk')) {
      // small knockback straight away from the blast, riding the position-level
      // gk field — the same decaying impulse traffic takes. A raw vx/vy impulse
      // is erased before the car moves: updatePlayer recomposes velocity from
      // fwd/lat every frame, grip decay and the maxSpeed clamp swallow it
      let ux = 0, uy = 0;
      if (d > 1) { ux = (p.container.x - x) / d; uy = (p.container.y - y) / d; }
      p.gkx = (p.gkx || 0) + ux * CANNON_KNOCK;
      p.gky = (p.gky || 0) + uy * CANNON_KNOCK;
    }
    if (scene.crashBurst) scene.crashBurst.emitParticleAt(p.container.x, p.container.y, 6);
    scene.cameraFor(local.seat).shake(80, 0.004);
    if (scene.showPopup) scene.showPopup('CANNON HIT!', local.seat);
  }
  // offline AI traffic takes the hit directly; in multiplayer the server
  // applies damage + knock to its AI cars inside handle_blast
  if (!scene.state.multiplayer) {
    for (const t of scene.traffic) {
      const d = Math.hypot(t.container.x - x, t.container.y - y);
      if (d > BLAST_R) continue;
      t.damage = Math.min(1, t.damage + 0.22);
      t.cruise = Math.max(45, t.baseCruise * (1 - t.damage * 0.35));
      if (d > 1) {
        const ux = (t.container.x - x) / d;
        const uy = (t.container.y - y) / d;
        t.kx = (t.kx || 0) + ux * CANNON_KNOCK;
        t.ky = (t.ky || 0) + uy * CANNON_KNOCK;
      }
    }
  }
}

// ---------------------------------------------------------------- gust (§7)

// GUST — Sparkle's wind push, reworked as a sustained corridor (§7). The
// press edge opens a 1.2 s window (3x the old 0.4 s burst) and a car-sized
// cloud line rides the nose; while the window is up, every car inside that
// line — GUST_REACH px of reach, GUST_HALF_W px wide — takes a continuous
// forward acceleration on the decaying gkx/gky field, and the FIRST touch of
// the cloud lands a one-shot GUST_BLOW impulse on top (§26): whoever the
// wind catches is thrown away, not just nudged. There is no gust event
// to relay: every client and the server derive the corridor from the synced
// position / heading / ab state (updateGustWind below, _gust_scale in
// server.py), so the push stays in sync across snapshots and hidden tabs.
function gustBurst(scene, local, player, fx, fy) {
  player.abilityActive = GUST_DUR;
  if (scene.showPopup) scene.showPopup('GUST!', local.seat);
  if (window.DustAudio && DustAudio.whoosh) DustAudio.whoosh();
  const nx = player.container.x + fx * (player.radius + 12);
  const ny = player.container.y + fy * (player.radius + 12);
  if (scene.gustStreaks) scene.gustStreaks.emitParticleAt(nx, ny, 10);
}

const GUST_DUR = 1.2;       // ability window — 3x the old 0.4 s one-shot (§7)
const GUST_REACH = 175;     // px ahead of Sparkle's centre: past the cloud's
                            // 128 px visual so its far end still takes a real
                            // push (the old 130 zeroed the falloff right there)
const GUST_HALF_W = 34;     // half the corridor width (68 px across ≈ three cars)
const GUST_ACC = 900;       // peak push acceleration at the nose, px/s² on gkx/gky
const GUST_KMAX = 1100;     // safety ceiling on the gk field, px/s — must clear
                            // the §26 blow plus a few frames of wind build-up
                            // (the wind equilibrium is GUST_ACC/3.5 ≈ 257, so
                            // this only ever binds on dt spikes / pile-ups)
const GUST_BLOW = 900;      // §26 one-shot throw on first cloud contact: a
                            // point-blank car slides ~GUST_BLOW/3.5 ≈ 260 px
const GUST_CLOUD_OFF = 64;  // px ahead of the centre the baked cloud rides

// Corridor membership: 0 outside the cloud line, else the forward falloff
// (full strength at the nose, zero at the reach edge). Mirrored server-side
// by _gust_scale in server.py — keep the two in step.
function gustScaleAt(sx, sy, heading, x, y) {
  const hfx = Math.sin(heading);
  const hfy = -Math.cos(heading);
  const relx = x - sx;
  const rely = y - sy;
  const fwd = relx * hfx + rely * hfy;
  if (fwd <= 0 || fwd > GUST_REACH) return 0;
  const lat = relx * -hfy + rely * hfx;
  if (Math.abs(lat) > GUST_HALF_W) return 0;
  return 1 - fwd / GUST_REACH;
}

// Sustained gust wind (§7): called once per frame before the seat loop.
// Every Sparkle window that is up — a local seat or a remote proxy — blows
// the cars this tab owns: the other seats and (offline) the AI traffic. The
// push lands on the same decaying gk field the cannon knock uses, so the
// slide is gk/3.5 once the window ends: on first cloud contact a stationary
// car takes the §26 one-shot GUST_BLOW throw — at 900 px/s it clears the
// 175 px reach in ~0.2 s (~280 px of total slide), the sustained wind mostly
// riding the launch out of the line. Remote proxies are never touched here (the victim's
// own tab pushes them, and online the server pushes its AI with the same
// corridor math); the shooter never pushes itself.
function updateGustWind(scene, dt) {
  const sources = [];
  for (const l of scene.locals) {
    const p = l.player;
    const car = l.roster[l.current];
    if (p.abilityActive > 0 && car.ability && car.ability.kind === 'gust') {
      sources.push({ x: p.container.x, y: p.container.y, heading: p.heading, seat: l });
    }
  }
  if (scene.remotes) {
    for (const e of scene.remotes.gustList()) {
      sources.push({ x: e.x, y: e.y, heading: e.heading, id: e.id });
    }
  }
  if (!sources.length) {
    // no Sparkle window up anywhere: every blow flag re-arms, so the next
    // window's first cloud touch throws again (§26)
    for (const l of scene.locals) l.player.gustBlown = false;
    for (const t of scene.traffic) t.gustBlown = false;
    return;
  }
  for (const l of scene.locals) {
    const p = l.player;
    const car = l.roster[l.current];
    let inWind = false;
    for (const src of sources) {
      if (src.seat === l || (src.id && l.net && l.net.playerId === src.id)) continue;
      // immunities (consistent with §6.6): the wind doesn't touch an active
      // ability — nitro i-frames, mid-CHARGE, mid-SILK, mid-FLIGHT — nor a
      // car airborne on a ramp launch (§6.4)
      if (p.rampFly > 0) continue;
      if (p.abilityActive > 0 && car.ability) {
        const kind = car.ability.kind;
        if (kind === 'nitro' || kind === 'charge' || kind === 'silk' || kind === 'flight') continue;
      }
      const scale = gustScaleAt(src.x, src.y, src.heading, p.container.x, p.container.y);
      if (!scale) continue;
      const hfx = Math.sin(src.heading);
      const hfy = -Math.cos(src.heading);
      inWind = true;
      if (!p.gustBlown) {
        // §26 blow-away: the first touch of the cloud throws the car — a
        // one-shot GUST_BLOW impulse on top of the sustained wind, sliding a
        // stationary car ~GUST_BLOW/3.5 px down the lane
        p.gkx = (p.gkx || 0) + hfx * GUST_BLOW;
        p.gky = (p.gky || 0) + hfy * GUST_BLOW;
        p.gustBlown = true;
      }
      let gx = p.gkx + hfx * GUST_ACC * scale * dt;
      let gy = p.gky + hfy * GUST_ACC * scale * dt;
      const mag = Math.hypot(gx, gy);
      if (mag > GUST_KMAX) { gx *= GUST_KMAX / mag; gy *= GUST_KMAX / mag; }
      p.gkx = gx;
      p.gky = gy;
    }
    if (!inWind) p.gustBlown = false; // out of every line: re-arm (§26)
  }
  // offline AI traffic gets the same corridor; online the server applies
  // it to its AI inside update_ai
  if (!scene.state.multiplayer) {
    for (const t of scene.traffic) {
      if (t.gustBlown == null) t.gustBlown = false;
      let inWind = false;
      for (const src of sources) {
        const scale = gustScaleAt(src.x, src.y, src.heading, t.container.x, t.container.y);
        if (!scale) continue;
        const hfx = Math.sin(src.heading);
        const hfy = -Math.cos(src.heading);
        inWind = true;
        if (!t.gustBlown) {
          t.kx = (t.kx || 0) + hfx * GUST_BLOW;
          t.ky = (t.ky || 0) + hfy * GUST_BLOW;
          t.gustBlown = true;
        }
        let kx = t.kx + hfx * GUST_ACC * scale * dt;
        let ky = t.ky + hfy * GUST_ACC * scale * dt;
        const mag = Math.hypot(kx, ky);
        if (mag > GUST_KMAX) { kx *= GUST_KMAX / mag; ky *= GUST_KMAX / mag; }
        t.kx = kx;
        t.ky = ky;
      }
      if (!inWind) t.gustBlown = false; // out of every line: re-arm (§26)
    }
  }
}

// ---- oriented-box collision (the sprite footprint is the hitbox) ----
// A car's nose points along its heading (the sprite is portrait, nose at
// -y before rotation): right = (cos h, sin h), forward = (sin h, -cos h).
// Boxes are { x, y, h, hw, hl }; a building uses h = 0, which reads as an
// axis-aligned box with half-extents (w/2, h/2).

// Projection radius of a box onto an arbitrary axis.
function obbProjRadius(h, hw, hl, ax, ay) {
  const s = Math.sin(h), c = Math.cos(h);
  return Math.abs(c * ax + s * ay) * hw + Math.abs(s * ax - c * ay) * hl;
}

// SAT minimum-translation vector: the least-penetration push that moves
// box b out of box a, or null when the boxes are clear. Mirrored by
// _obb_mtv in server.py — the online authority runs the same geometry.
function obbMTV(a, b) {
  const axes = [
    [Math.cos(a.h), Math.sin(a.h)],
    [Math.sin(a.h), -Math.cos(a.h)],
    [Math.cos(b.h), Math.sin(b.h)],
    [Math.sin(b.h), -Math.cos(b.h)],
  ];
  const dx = b.x - a.x, dy = b.y - a.y;
  let best = null;
  for (const [ax, ay] of axes) {
    const depth = obbProjRadius(a.h, a.hw, a.hl, ax, ay)
      + obbProjRadius(b.h, b.hw, b.hl, ax, ay)
      - Math.abs(dx * ax + dy * ay);
    if (depth <= 0) return null;
    if (!best || depth < best.depth) best = { ax, ay, depth };
  }
  const s = (dx * best.ax + dy * best.ay) < 0 ? -1 : 1;
  return { x: best.ax * best.depth * s, y: best.ay * best.depth * s };
}

// Closest point on box a to (px, py) — the circle-vs-box test (the
// fountain basin) and a handy contact point for crash sparks.
function obbClosest(a, px, py) {
  const s = Math.sin(a.h), c = Math.cos(a.h);
  const rx = px - a.x, ry = py - a.y;
  const lu = Phaser.Math.Clamp(rx * c + ry * s, -a.hw, a.hw);
  const lv = Phaser.Math.Clamp(rx * s - ry * c, -a.hl, a.hl);
  return { x: a.x + c * lu + s * lv, y: a.y + s * lu - c * lv };
}

function collideBuildings(scene, local, player) {
  // SILK RIDE / staging ghosts phase straight through buildings
  if (player.phase) return;
  const noKnock = isInvulnerable(local, player);
  const ch = carHalf(local.roster[local.current].key);
  for (const b of BUILDINGS) {
    // the building is an axis-aligned box, the car an oriented box riding
    // its heading — the boxes meet face to face, no circle slack
    const mtv = obbMTV(
      { x: b.x, y: b.y, h: 0, hw: b.w / 2, hl: b.h / 2 },
      { x: player.container.x, y: player.container.y, h: player.heading, hw: ch.hw, hl: ch.hl },
    );
    if (!mtv) continue;
    player.container.x += mtv.x;
    player.container.y += mtv.y;
    const len = Math.hypot(mtv.x, mtv.y);
    const ux = mtv.x / len, uy = mtv.y / len;
    const impact = Math.hypot(player.vx, player.vy);
    const dot = player.vx * ux + player.vy * uy;
    // nitro i-frames: the car is pushed out of the wall but keeps its speed —
    // it slides along instead of bouncing off
    if (dot < 0 && !noKnock) {
      player.vx -= dot * ux * 1.3;
      player.vy -= dot * uy * 1.3;
    }
    endCharge(scene, local, player);
    if (impact > 90) {
      crash(scene, local, player, impact * 0.9,
        player.container.x - ux * len * 0.5, player.container.y - uy * len * 0.5);
    }
  }
}

// Gantry posts (§6.4 rework): the uprights on the snapped gate-line
// endpoints — the very boxes main.js draws (GATE_POSTS), so the collision
// matches the picture. They only exist while a race is up (the gantry layer
// is hidden otherwise, so free-roam cars never meet an invisible post), and
// staging ghosts / silk-riders phase through them like the buildings. The
// posts stand on the sand side of the white lines: a car on the road clears
// them, a corner-cutter or an edge-hugger finds them solid — and the gate
// points are placed clear of every driveway / spur mouth, so no mouth is
// ever blocked (the fountain spur stays drivable).
function collideGatePosts(scene, local, player) {
  if (!scene.gateGantry || !scene.gateGantry.visible) return;
  // SILK RIDE / staging ghosts phase straight through the posts
  if (player.phase) return;
  const noKnock = isInvulnerable(local, player);
  const ch = carHalf(local.roster[local.current].key);
  for (const p of GATE_POSTS) {
    const mtv = obbMTV(
      { x: p.x, y: p.y, h: 0, hw: p.r, hl: p.r },
      { x: player.container.x, y: player.container.y, h: player.heading, hw: ch.hw, hl: ch.hl },
    );
    if (!mtv) continue;
    player.container.x += mtv.x;
    player.container.y += mtv.y;
    const len = Math.hypot(mtv.x, mtv.y);
    const ux = mtv.x / len, uy = mtv.y / len;
    const impact = Math.hypot(player.vx, player.vy);
    const dot = player.vx * ux + player.vy * uy;
    if (dot < 0 && !noKnock) {
      player.vx -= dot * ux * 1.3;
      player.vy -= dot * uy * 1.3;
    }
    endCharge(scene, local, player);
    if (impact > 90) {
      crash(scene, local, player, impact * 0.9,
        player.container.x - ux * len * 0.5, player.container.y - uy * len * 0.5);
    }
  }
}

// Fountain basin: circular bounce, no crash damage (§6.1). Ghost cars
// (staging fallback), silk-riders and phasing cars skip it entirely.
function collideFountain(scene, local, player) {
  if (player.phase) return;
  const noKnock = isInvulnerable(local, player);
  const ch = carHalf(local.roster[local.current].key);
  const pbox = {
    x: player.container.x, y: player.container.y,
    h: player.heading, hw: ch.hw, hl: ch.hl,
  };
  // circle basin vs the oriented car box: the closest point on the car to
  // the basin centre is the contact — push the car straight out along that
  // line so the box just clears the rim
  const near = obbClosest(pbox, FOUNTAIN.x, FOUNTAIN.y);
  const dx = near.x - FOUNTAIN.x, dy = near.y - FOUNTAIN.y;
  const d = Math.hypot(dx, dy);
  if (d >= FOUNTAIN.r) return;
  let ux, uy;
  if (d > 0) {
    ux = dx / d; uy = dy / d;
    player.container.x += ux * (FOUNTAIN.r - d);
    player.container.y += uy * (FOUNTAIN.r - d);
  } else {
    // the basin centre sits inside the car: escape along the shallower of
    // the two box axes instead of an arbitrary radial
    const s = Math.sin(player.heading), c = Math.cos(player.heading);
    const rx = FOUNTAIN.x - pbox.x, ry = FOUNTAIN.y - pbox.y;
    const pu = rx * c + ry * s, pv = rx * s - ry * c;
    const eu = ch.hw + FOUNTAIN.r - Math.abs(pu);
    const ev = ch.hl + FOUNTAIN.r - Math.abs(pv);
    if (eu <= ev) {
      const sg = pu >= 0 ? 1 : -1;
      ux = -c * sg; uy = -s * sg;
      player.container.x += ux * eu;
      player.container.y += uy * eu;
    } else {
      const sg = pv >= 0 ? 1 : -1;
      ux = -s * sg; uy = c * sg;
      player.container.x += ux * ev;
      player.container.y += uy * ev;
    }
  }
  const dot = player.vx * ux + player.vy * uy;
  if (dot < 0 && !noKnock) {
    player.vx -= dot * ux * 1.3;
    player.vy -= dot * uy * 1.3;
  }
  endCharge(scene, local, player);
}

function collideCars(scene, local) {
  const player = local.player;
  // silk riders and staging ghosts phase through parked cars and traffic
  if (player.phase) return;
  const pSpeed = Math.hypot(player.vx, player.vy);
  // Boulder spin-out (§6.6): a charging Boulder whips any traffic car it
  // touches — the struck car loses steering and spins out (offline traffic
  // only; multiplayer traffic is server-owned and spun via the server relay)
  const myCar = local.roster[local.current];
  const boulderCharging = player.abilityActive > 0 && myCar.ability
    && myCar.ability.kind === 'charge';
  const ch = carHalf(myCar.key);

  for (const p of scene.parked) {
    // parked cars carry their own rotation and key: the box rides both, so
    // a car parked end-on meets noses, side-on meets fenders, and a parked
    // Blaze stays the narrow half-width car it is
    const pCh = carHalf(p.key);
    const mtv = obbMTV(
      { x: p.x, y: p.y, h: p.rotation || 0, hw: pCh.hw, hl: pCh.hl },
      { x: player.container.x, y: player.container.y, h: player.heading, hw: ch.hw, hl: ch.hl },
    );
    if (!mtv) continue;
    player.container.x += mtv.x;
    player.container.y += mtv.y;
    const len = Math.hypot(mtv.x, mtv.y);
    const ux = mtv.x / len, uy = mtv.y / len;
    const dot = player.vx * ux + player.vy * uy;
    if (dot < 0) {
      player.vx -= dot * ux * 1.3;
      player.vy -= dot * uy * 1.3;
    }
    endCharge(scene, local, player);
    if (pSpeed > 100) {
      crash(scene, local, player, pSpeed,
        player.container.x - ux * len * 0.5, player.container.y - uy * len * 0.5);
    }
  }

  // Multiplayer: the server owns AI and remote-seat positions, but this
  // client is also authoritative for its own car — and the server trusts
  // whatever position it reports. Without a local push the player reports
  // a penetrating position every tick and the server's half-push on the AI
  // side never catches up (the player half of the correction is overwritten
  // by the next report). Push the local car fully out of every remote box
  // and kill the velocity component heading into it; the remote side is
  // never moved locally (its next snapshot overwrites that, and the server
  // is the collision authority there). A charging Boulder still plows:
  // the server shoves the struck car, so no self-push fights it.
  const remoteBoxes = scene.state.multiplayer && scene.remotes
    ? [...scene.remotes.aiBoxes(), ...scene.remotes.playerBoxes()]
    : [];
  for (const ai of (scene.state.multiplayer ? remoteBoxes : scene.traffic)) {
    const remote = scene.state.multiplayer;
    const aiCh = carHalf(ai.key);
    const mtv = obbMTV(
      { x: player.container.x, y: player.container.y, h: player.heading, hw: ch.hw, hl: ch.hl },
      { x: remote ? ai.x : ai.container.x, y: remote ? ai.y : ai.container.y,
        h: ai.heading, hw: aiCh.hw, hl: aiCh.hl },
    );
    if (!mtv) continue;
    if (remote) {
      // A phasing remote (Mosey SILK RIDE / Blaze FLIGHT) must not be
      // pushed against — mirror the server's PHASING_CARS skip. Without
      // this, a silk-riding remote drags every nearby car with it because
      // each client self-pushes out of the phasing box every frame.
      if (boulderCharging || ai.phasing) continue;
      // mtv pushes the AI box out of the player box (the server's
      // resolve_contacts uses the same convention: server.py negates it to
      // escape). Push most of the way out to stop jitter/riding, but leave a
      // sliver of overlap so the server's authoritative OBB contact still
      // sees the collision (a full push-out made rear-end AI hits and MP tag
      // contacts invisible to the server because the client reported a
      // non-penetrating position before the server tick observed it).
      const len = Math.hypot(mtv.x, mtv.y);
      const ux = -mtv.x / len, uy = -mtv.y / len;
      player.container.x += ux * len * 0.65;
      player.container.y += uy * len * 0.65;
      // Closing speed along the contact normal, measured BEFORE any
      // response. Remote boxes carry no velocity (the snapshots don't
      // relay vx/vy), so the remote counts as stationary. The local car
      // crashes here — the server's hit relay lands on top and crash()'s
      // 0.45 s cooldown keeps the damage single-counted, the same pattern
      // collideLocals uses.
      const closing = -((player.vx - (ai.vx || 0)) * ux
        + (player.vy - (ai.vy || 0)) * uy);
      const rel = Math.hypot(player.vx - (ai.vx || 0),
        player.vy - (ai.vy || 0));
      const impactSpeed = Math.max(closing, rel * 0.35);
      endCharge(scene, local, player);
      if (impactSpeed > 80) {
        crash(scene, local, player, impactSpeed,
          (player.container.x + ai.x) / 2,
          (player.container.y + ai.y) / 2);
      }
      // No velocity cancel and no local impulse: the server owns the remote
      // side. The old cancel killed the into-box velocity component before
      // the state sync left, so the server's hit gate (server.py
      // resolve_contacts measures closing from the reported velocity) saw
      // ~zero approach and rear-ends/T-bones against remote cars bounced
      // silently — no hit relay, no crash, no AI damage. Without it the
      // server sees the approach, fires the hit relay, applies its own
      // impulse and relays the bump back (onNetBump).
      continue;
    }
    const rel = Math.hypot(player.vx - (ai.vx || 0), player.vy - (ai.vy || 0));
    // Closing speed along the contact normal (positive = approaching). A
    // rear-end into same-direction traffic has a small speed delta but a real
    // closing component; total relative speed alone missed those hits.
    const ul = Math.hypot(mtv.x, mtv.y) || 1;
    const pux = -mtv.x / ul, puy = -mtv.y / ul;
    const closing = -((player.vx - (ai.vx || 0)) * pux + (player.vy - (ai.vy || 0)) * puy);
    const impactSpeed = Math.max(closing, rel * 0.35);
    if (boulderCharging) {
      // CHARGE plow-through (§6.6): Boulder bulldozes traffic — the struck
      // car is shoved fully aside and spun, but Boulder keeps his line: no
      // push, no endCharge, no crash damage
      ai.container.x += mtv.x;
      ai.container.y += mtv.y;
      applySpin(ai, player.container.x, player.container.y);
    } else {
      // equal masses: each car gives half the penetration back
      player.container.x -= mtv.x * 0.5;
      player.container.y -= mtv.y * 0.5;
      ai.container.x += mtv.x * 0.5;
      ai.container.y += mtv.y * 0.5;
      // Position alone doesn't separate a sustained contact: with the
      // throttle held the nose re-penetrates every frame faster than the
      // half-push resolves it, and the two cars lock together (seen pressed
      // side-on off the racing line). Kill the player's velocity component
      // heading INTO the AI — a 1.3x cancel, the same bounce the parked cars
      // and the fountain use — and kick the struck car away along the
      // collision normal through its kx/ky knock field (ai.vx/vy are
      // rebuilt from heading+speed each frame, so the impulse has to ride
      // the decaying knock channels instead).
      const dot = player.vx * pux + player.vy * puy;
      if (dot < 0) {
        player.vx -= dot * pux * 1.3;
        player.vy -= dot * puy * 1.3;
      }
      const kick = Math.min(140, impactSpeed * 0.6);
      ai.kx = (ai.kx || 0) + (mtv.x / ul) * kick;
      ai.ky = (ai.ky || 0) + (mtv.y / ul) * kick;
      endCharge(scene, local, player);
      if (impactSpeed > 80) {
        crash(scene, local, player, impactSpeed,
          (player.container.x + ai.container.x) / 2,
          (player.container.y + ai.container.y) / 2);
      }
    }
    if (ai.crashCooldown <= 0 && impactSpeed > 60) {
      ai.crashCooldown = 0.6;
      ai.damage = Math.min(1, ai.damage + Math.min(0.25, impactSpeed / 2500));
      ai.cruise = Math.max(45, ai.baseCruise * (1 - ai.damage * 0.35));
      ai.sprite.setTint(ai.damage > 0.6 ? 0xb0a090 : 0xd8c8b8);
      if (scene.showPopup) scene.showPopup('TRAFFIC HIT', local.seat);
    }
  }
}

// local-vs-local bump: both seats are real players, so they push each other
// apart immediately (the server's bump/hit relay lands on top, but the 0.45s
// crash cooldown keeps damage from double-counting)
function collideLocals(scene, locals) {
  if (locals.length < 2) return;
  const a = locals[0].player;
  const b = locals[1].player;
  // silk riders and staging ghosts phase through the other seat's car too
  if (a.phase || b.phase) return;
  const aCh0 = carHalf(locals[0].roster[locals[0].current].key);
  const bCh0 = carHalf(locals[1].roster[locals[1].current].key);
  const mtv = obbMTV(
    { x: a.container.x, y: a.container.y, h: a.heading, hw: aCh0.hw, hl: aCh0.hl },
    { x: b.container.x, y: b.container.y, h: b.heading, hw: bCh0.hw, hl: bCh0.hl },
  );
  if (!mtv) return;
  const len = Math.hypot(mtv.x, mtv.y);
  const ux = mtv.x / len, uy = mtv.y / len;
  const push = len / 2;
  // capture the charge state before endCharge clears it (§6.6 spin-out)
  const carA = locals[0].roster[locals[0].current];
  const carB = locals[1].roster[locals[1].current];
  const aCharging = a.abilityActive > 0 && carA.ability && carA.ability.kind === 'charge';
  const bCharging = b.abilityActive > 0 && carB.ability && carB.ability.kind === 'charge';
  // CHARGE plow-through (§6.6): a charging seat bulldozes through the other
  // seat's car too — the struck seat is shoved fully aside, spun and
  // crashed; the charger keeps his line (no push, no endCharge, no crash
  // damage). Two charging Boulders pass straight through each other.
  if (aCharging && !bCharging) {
    b.container.x += ux * 2 * push;
    b.container.y += uy * 2 * push;
  } else if (bCharging && !aCharging) {
    a.container.x -= ux * 2 * push;
    a.container.y -= uy * 2 * push;
  } else {
    a.container.x -= ux * push;
    a.container.y -= uy * push;
    b.container.x += ux * push;
    b.container.y += uy * push;
  }
  if (!aCharging) endCharge(scene, locals[0], a);
  if (!bCharging) endCharge(scene, locals[1], b);
  // Boulder spin-out (§6.6): a charging seat whips the other seat's car.
  // Applied locally for instant feedback; the server's resolve_contacts also
  // relays a spin to the struck seat — applySpin is idempotent (it just
  // resets the timer), so the two never stack into a longer whip.
  if (aCharging) applySpin(b, a.container.x, a.container.y);
  if (bCharging) applySpin(a, b.container.x, b.container.y);

  const rel = Math.hypot(a.vx - b.vx, a.vy - b.vy);
  // closing speed along the contact normal (same reason as traffic): a rear-end
  // into same-direction travel has small rel but real closing.
  const closing = -((a.vx - b.vx) * (-ux) + (a.vy - b.vy) * (-uy));
  const impactSpeed = Math.max(Math.abs(closing), rel * 0.35);
  if (impactSpeed > 80) {
    const ix = (a.container.x + b.container.x) / 2;
    const iy = (a.container.y + b.container.y) / 2;
    // the charger is plowed through, not crashed into — only the struck
    // seat takes the hit
    if (!aCharging) crash(scene, locals[0], a, impactSpeed, ix, iy);
    if (!bCharging) crash(scene, locals[1], b, impactSpeed, ix, iy);
  }
}

function clampToWorld(scene, local, player) {
  const min = WORLD.wall + 14;
  const maxX = WORLD.width - WORLD.wall - 14;
  const maxY = WORLD.height - WORLD.wall - 14;
  let impact = 0;
  let touchedWall = false;

  if (player.container.x < min) {
    impact = Math.max(impact, -player.vx);
    player.container.x = min;
    if (player.vx < 0) player.vx = 0;
    touchedWall = true;
  } else if (player.container.x > maxX) {
    impact = Math.max(impact, player.vx);
    player.container.x = maxX;
    if (player.vx > 0) player.vx = 0;
    touchedWall = true;
  }
  if (player.container.y < min) {
    impact = Math.max(impact, -player.vy);
    player.container.y = min;
    if (player.vy < 0) player.vy = 0;
    touchedWall = true;
  } else if (player.container.y > maxY) {
    impact = Math.max(impact, player.vy);
    player.container.y = maxY;
    if (player.vy > 0) player.vy = 0;
    touchedWall = true;
  }

  // a charging car that reaches the map wall is stopped by it — the wall is
  // "something it ran into"
  if (touchedWall) endCharge(scene, local, player);
  if (impact > 120) crash(scene, local, player, impact, player.container.x, player.container.y);
}

// ---------------------------------------------------------------- AI traffic

function createTraffic(scene) {
  const list = [];
  for (const spawn of AI_SPAWN) {
    // cars v2: roll this car's traffic scheme at traffic creation -- one roll
    // per car per game (world.js aiSchemeKey). The rolled key drives the
    // sprite texture, the row's footprint/fuel lookups and everything the
    // remote render mirrors; AI_SPAWN itself keeps the canonical keys.
    const key = aiSchemeKey(spawn.key);
    const container = scene.add.container(spawn.x, spawn.y).setDepth(5);
    const shadow = scene.add.ellipse(1, 3, 24, 34, 0x000000, 0.18);
    const sprite = scene.add.sprite(0, 0, key).setOrigin(0.5, 0.5)
      .setScale(CAR_BASE_SCALE);
    container.add([shadow, sprite]);
    list.push({
      container, sprite,
      key, name: spawn.name,
      heading: spawn.heading,
      speed: spawn.cruise * 0.8,
      vx: 0, vy: 0,
      baseCruise: spawn.cruise,
      cruise: spawn.cruise,
      // cannon knock impulse (added by applyBlast, decays in updateTraffic —
      // vx/vy are recomputed from heading every tick, so a plain impulse
      // there would be overwritten)
      kx: 0, ky: 0,
      // Boulder spin-out (§6.6): seconds left of the whip + its direction
      spin: 0, spinDir: 1,
      wpIndex: spawn.wp,
      damage: 0,
      crashCooldown: 0,
      // errand brain state (§6.8): fuel + the patrol/service mind that burns
      // it. Every field is initialized here (and defensively re-initialized
      // in trafficBrainUpdate) so nothing downstream can touch undefined.
      fuel: 1,
      fuelDrain: trafficFuelDrain(key),
      aimX: spawn.x,
      aimY: spawn.y,
      cap: 1,
      // §61 route projection, set by the patrol brain every frame (the lane
      // frame in updateTraffic reads it) — null until the first brain tick
      routeProj: null,
      brain: trafficBrainFresh(),
      // Lane-indexed following (Phase A): preferred lateral lane, signed in
      // the ring band's traffic frame (+ = right of travel = ring-inside).
      // Cars start spread across the two lanes; the pass logic in
      // updateTraffic moves them as needed. Mirrors the server's Game init.
      laneTarget: list.length % 2 === 0 ? AI_LANE_OFF : -AI_LANE_OFF,
      laneTimer: 0,
    });
  }
  return list;
}

function wrapAngle(a) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

// Nearest point on the four ring-band centerlines. Road adhesion aims at it
// when merging a car back onto the loop, and the lane-aware avoidance
// measures the swerve room from it. Ring bands only: driveways and the
// plaza spurs are terrain 'road', so a car standing on them never latches,
// and only the ring has a traffic direction to merge back along.
function nearestRingPoint(x, y) {
  let bestBand = null, bestX = x, bestY = y, bestD = Infinity;
  for (const band of [ROAD.top, ROAD.bottom, ROAD.left, ROAD.right]) {
    const horiz = band.w >= band.h;
    const cx = horiz ? Phaser.Math.Clamp(x, band.x, band.x + band.w) : band.x + band.w / 2;
    const cy = horiz ? band.y + band.h / 2 : Phaser.Math.Clamp(y, band.y, band.y + band.h);
    const d = Math.hypot(cx - x, cy - y);
    if (d < bestD) { bestD = d; bestBand = band; bestX = cx; bestY = cy; }
  }
  return { band: bestBand, x: bestX, y: bestY, d: bestD };
}

// The ring traffic frame at (x, y): the nearest centerline point plus that
// band's canonical clockwise travel direction. right = (-dirY, dirX) points
// at the ring's inside (clockwise loop + right-hand traffic), which is how
// the lane offsets are measured. Mirrors the server's _ring_frame.
function ringFrame(x, y) {
  const near = nearestRingPoint(x, y);
  if (!near.band) return null;
  const band = near.band;
  const horiz = band.w >= band.h;
  return {
    cx: near.x, cy: near.y, d: near.d,
    dirX: horiz ? (band.y < WORLD.height / 2 ? 1 : -1) : 0,
    dirY: horiz ? 0 : (band.x < WORLD.width / 2 ? -1 : 1),
  };
}

function updateTraffic(scene, traffic, locals, dt) {
  for (let i = 0; i < traffic.length; i++) {
    const ai = traffic[i];
    if (!ai.brain) ai.brain = trafficBrainFresh();

    // Boulder spin-out (§6.6): a struck traffic car whips around, out of
    // control — its heading is forced by the spin rate and the normal
    // steering/avoidance is skipped while it spins. vx/vy are recomputed
    // from the (rotating) heading below, so the car swings out in an arc.
    const spinning = (ai.spin || 0) > 0;
    if (spinning) {
      ai.spin = Math.max(0, ai.spin - dt);
      ai.heading += ai.spinDir * SPIN_RATE * dt;
    }

    // errand brain (§6.8): patrol the loop, or route itself to the pump /
    // garage for fuel / repairs. It sets the aim point + a speed cap; this
    // function keeps owning avoidance, steering, speed easing and damage.
    trafficBrainUpdate(ai, scene, traffic, dt);

    // Road adhesion: an avoidance bulge — overtaking on the narrow 100 px
    // band, or a player cutting in near a corner — can push the car onto
    // sand, and a one-shot correction just rides the boundary back out
    // (avoidance pushes it off again the moment the wheels touch dirt).
    // So adhesion is sticky: once triggered it merges the car back along
    // the ring road in the traffic direction, zeroes avoidance and turns
    // harder, and only releases once the car is settled on a band's
    // centerline AND pointing along it. Cannon-knock recovery benefits
    // too; service stops stay under the brain's control. A car that runs
    // dry OFF the road (tow mode) keeps adhesion and is allowed a crawl cap
    // by the brain — otherwise it strands on the sand for the whole tow
    // hold (seen: a towed car crept 8 px deeper off the top road while the
    // 2 s hold ran, adhesion force-disabled for 'tow').
    if (ai.adhere == null) ai.adhere = false;
    const servicing = ai.brain.mode === 'refuel' || ai.brain.mode === 'repair';
    if (servicing) {
      ai.adhere = false;
    } else if (terrainAt(ai.container.x, ai.container.y) !== 'road'
        && (ai.speed > 20 || ai.brain.mode === 'tow')) {
      ai.adhere = true;
    }
    let turnRate = 1.9;
    let adhering = false;
    if (ai.adhere) {
      const x0 = ai.container.x, y0 = ai.container.y;
      // Ring bands only: driveways and the plaza spurs are road terrain
      // anyway, so a car standing on them never latches, and only the ring
      // has a traffic direction to merge back along.
      //
      // The aim is a point on the patrol-loop centerline 140 px AHEAD of the
      // car in the traffic direction (AI_GRAPH.ringAhead): it projects onto
      // the nearest loop segment and walks forward ALONG the loop, wrapping
      // around corners and the loop's end onto the next legs. Merging back
      // ALONG the road keeps the recovery on sealed ground and ends with a
      // heading that matches it. A per-band lookahead clamped to the band
      // span instead points BACKWARD for a car knocked off-road past a band
      // end — at the top-right corner at 150% pace a 525 px/s car overshot
      // onto the sand 25 px past the top band's end, the clamp aimed it back
      // the way it came while the release condition demanded the canonical
      // (eastbound) heading, and it full-lock orbited the clamp for 20+ s
      // instead of merging (traced: steady ~2.5 rad/s lock at 53-111 px/s).
      // Walking the loop aims into the corner and onto the next band, and
      // the aim is continuous around corners — no band-hopping orbit either.
      //
      // Release is checked against the NEAREST band's centerline: the merge
      // aim wraps around corners, so the band the car ends up on is not
      // necessarily the one it left the road on.
      const near = ringFrame(x0, y0);
      if (near) {
        const horiz = near.dirY === 0;
        const canon = Math.atan2(near.dirX, -near.dirY);
        const lat = horiz ? Math.abs(y0 - near.cy) : Math.abs(x0 - near.cx);
        const alignErr = Math.abs(wrapAngle(canon - ai.heading));
        if (lat < 18 && alignErr < 0.55 && terrainAt(x0, y0) === 'road') {
          ai.adhere = false; // settled back in the lane: the brain drives again
        } else {
          adhering = true;
          const ahead = AI_GRAPH.ringAhead(x0, y0, 140);
          let ax = ahead.x - x0;
          let ay = ahead.y - y0;
          if (ax * ax + ay * ay < 1) {
            // Degenerate: sitting exactly on the aim point — atan2(0, 0)
            // would aim due east; fall back to the nearest band's canonical
            // direction instead.
            ax = near.dirX;
            ay = -near.dirY;
          }
          ai.aimX = x0 + ax;
          ai.aimY = y0 + ay;
          turnRate = 2.6;
        }
      }
    }

    const dx = ai.aimX - ai.container.x;
    const dy = ai.aimY - ai.container.y;

    let diff = wrapAngle(Math.atan2(dx, -dy) - ai.heading);
    let avoid = 0;
    let slow = 1;

    // Lane-indexed following (Phase A): the ring frame for this car — null
    // while off the ring band, mid-adhesion merge, or on a service errand,
    // where lanes do not apply and the old centerline rules govern. lat is
    // the car's signed offset from the band centerline in the traffic frame
    // (+ = right of travel). Mirrors the server's update_ai (svc is None and
    // not adhering maps to patrol mode and not adhering).
    if (ai.laneTarget == null) ai.laneTarget = i % 2 === 0 ? AI_LANE_OFF : -AI_LANE_OFF;
    if (ai.laneTimer == null) ai.laneTimer = 0;
    let frame = null;
    let lat = 0;
    let laneOff = AI_LANE_OFF;
    if (!adhering && ai.brain.mode === 'patrol') {
      // §61 local lane frame: the ROUTE segment under the car, not the
      // nearest global band (ringFrame) — kills the corner frame-flip class
      // and makes lane following valid on any loop shape (figure-8, angled
      // bands). proj comes from the patrol brain this frame (trafficbrain.js),
      // mirroring the server's svc-is-None branch; the anchor is the segment's
      // start sample + its direction, lat the signed right-of-travel offset
      // from the projected foot point.
      const proj = ai.routeProj;
      const half = proj.half;
      laneOff = Math.min(AI_LANE_OFF,
                         Math.max(0, half - CAR_HALF_DEFAULT.hw - AI_LANE_MARGIN));
      if (proj.dist <= half + AI_LANE_RANGE_PAD) {
        const a = AI_ROUTE.samples[proj.idx];
        const dir = AI_ROUTE.segDir(proj.idx);
        frame = { cx: a.x, cy: a.y, dirX: dir[0], dirY: dir[1], d: proj.dist };
        lat = proj.lat;
      }
    }
    let blockedHome = false;  // slower car in the +lane (ring-inside)
    let blockedAway = false;  // slower car in the -lane (ring-outside)

    // Corner approach hold (mirror of the server's update_ai): one sharp-node
    // lookup feeds the hold drag in check() and the no-pass freeze below.
    const sharpDist = AI_GRAPH.sharpDist(ai.container.x, ai.container.y);
    const cornerHold = sharpDist < AI_CORNER_HOLD_DIST;

    const check = (ox, oy, speed) => {
      const ddx = ox - ai.container.x;
      const ddy = oy - ai.container.y;
      const dist = Math.hypot(ddx, ddy);
      if (dist > 120 || dist < 0.01) return;
      const fx = Math.sin(ai.heading);
      const fy = -Math.cos(ai.heading);
      if (ddx * fx + ddy * fy <= 0) return;
      const side = ddx * Math.cos(ai.heading) + ddy * Math.sin(ai.heading);
      if (dist <= 60) {
        avoid -= Math.sign(side || 1) * (1 - dist / 60) * 0.5;
      }
      if (frame === null) {
        // Car-following (old rule, off-ring and service errands): match the
        // leader's pace at a bumper-clearing gap. The old 0.45 floor let a
        // fast car sit ~30 px off a slow one at 74% throttle — the pack rode
        // the loop as one stacked clump (seen in online play; the same math
        // ran offline). (dist-16)/48 puts that equilibrium ~45 px apart —
        // bumper-to-bumper traffic, still clear of the 36 px box length; the
        // 0.35 floor still lets a queued car creep up to a stopped leader.
        slow = Math.min(slow, Phaser.Math.Clamp((dist - 16) / 48, 0.35, 1));
        return;
      }
      const lat_o = (ox - frame.cx) * -frame.dirY + (oy - frame.cy) * frame.dirX;
      // Lane blockers are lane-centric, not me-centric: a slower leader
      // ahead sitting in either lane flags that lane, even while I am
      // mid-merge between them — a car 35 px off my nose in the lane I am
      // converging on still blocks it (the old position-gated check let
      // merge-ins clip exactly that tail).
      if (speed < ai.cruise * AI_LANE_SLOW) {
        if (Math.abs(lat_o - laneOff) < AI_LANE_DIFF) blockedHome = true;
        if (Math.abs(lat_o + laneOff) < AI_LANE_DIFF) blockedAway = true;
      }
      // Following drag is position-centric AND role-based: only a leader
      // physically in my lane drags my speed. An adjacent-lane car I am
      // passing (or that is passing me) must not slow me down — and neither
      // does a car ahead that is faster than me: it is overtaking, not
      // leading. (Mirrors the server's update_ai.)
      if (Math.abs(lat_o - lat) < AI_LANE_DIFF && speed <= ai.speed) {
        slow = Math.min(slow, Phaser.Math.Clamp((dist - 16) / 48, 0.35, 1));
      }
      // Corner approach hold (mirror of server.py): inside the hold radius of
      // a sharp node ANY slower leader ahead drags this car, not just a
      // same-lane one — the lane separation is compressed there, so a pass
      // started in the zone ends in contact. Wider window than the same-lane
      // drag (denominator 96): the closing speed is shed before the 42 px
      // contact floor is reached.
      if (cornerHold && speed < ai.cruise * AI_LANE_SLOW) {
        slow = Math.min(slow, Phaser.Math.Clamp((dist - 16) / 96, 0.35, 1));
      }
    };

    // AI yields to every local seat's car, not just one
    for (const local of locals) {
      check(local.player.container.x, local.player.container.y,
            Math.hypot(local.player.vx, local.player.vy));
    }
    for (let j = 0; j < traffic.length; j++) {
      if (j !== i) check(traffic[j].container.x, traffic[j].container.y,
                         traffic[j].speed);
    }

    // Lane-aware avoidance: on the narrow 100 px ring band there is no room
    // to sling around a car ahead — the bulge pushes the follower onto the
    // sand edge, adhesion pulls it back, the bulge starts again: a limit
    // cycle that railroaded cars along the whole bottom road (seen following
    // at ~60 px, touching the edge every ~130 frames). The bulge direction
    // is sign(avoid) * (cos h, sin h); when the nearest ring band has no
    // room to swerve that way, drop the swerve and let the speed easing
    // hold the distance instead.
    if (avoid !== 0) {
      const band = nearestRingPoint(ai.container.x, ai.container.y).band;
      if (band) {
        const horiz = band.w >= band.h;
        const s = Math.sign(avoid)
          * (horiz ? Math.sin(ai.heading) : Math.cos(ai.heading));
        const room = horiz
          ? (s > 0 ? band.y + band.h - ai.container.y : ai.container.y - band.y)
          : (s > 0 ? band.x + band.w - ai.container.x : ai.container.x - band.x);
        if (room < 34) avoid = 0;
      }
    }

    // Lane decision (Phase A): step aside when this lane holds a slower
    // car, and only return home once both lanes ahead are clear. The commit
    // timer stops flapping; "both lanes clear" stops the ping-pong a pair of
    // slow cars would otherwise cause. Mirrors the server's update_ai.
    if (frame !== null) {
      ai.laneTimer = Math.max(0, ai.laneTimer - dt);
      // Phase C no-pass windows (mirror of the server's update_ai): freeze
      // lane decisions near a merge point or a sharp corner — the car holds
      // its committed lane. The lane-keeper below still steers toward it, so
      // a car mid-change finishes the change instead of freezing between the
      // lanes.
      const noPass =
        AI_GRAPH.mergeDist(ai.container.x, ai.container.y) < AI_NO_PASS_MERGE
        || sharpDist < AI_NO_PASS_CORNER;
      if (!noPass) {
        const here = ai.laneTarget > 0 ? blockedHome : blockedAway;
        const there = ai.laneTarget > 0 ? blockedAway : blockedHome;
        if (here && !there) {
          ai.laneTarget = ai.laneTarget > 0 ? -laneOff : laneOff;
          ai.laneTimer = AI_LANE_COMMIT;
        } else if (!here && !blockedHome && ai.laneTimer <= 0) {
          ai.laneTarget = laneOff;
        }
      }
      // Proportional lane-keeper: steer toward laneTarget in the band's
      // right frame. It self-nulls as the car converges (first-order, no
      // overshoot), and |lat| <= AI_LANE_OFF keeps the swing inside the
      // band — so unlike the obstacle bulge above it is never dropped by
      // the room<34 check: that check kills the swerve, the lane term is
      // how the car actually changes lanes on the narrow band.
      const shift = Phaser.Math.Clamp((ai.laneTarget - lat) / 40, -1, 1);
      avoid += shift * 0.75;
    }

    if (adhering) avoid = 0; // back on track: no more bulging until on dirt
    diff += avoid;
    if (!spinning) ai.heading += Phaser.Math.Clamp(diff, -turnRate * dt, turnRate * dt);

    let targetSpeed = ai.cruise * slow * (1 - ai.damage * 0.3)
      * (ai.cap == null ? 1 : ai.cap);
    if (adhering) {
      // Absolute recovery cap first (a share of cruise would let a fast car
      // slingshot past the aim whenever it points at it), then the diff term
      // on top: chasing the loop-centerline lookahead with a turning circle
      // larger than the distance to it never converges — the car orbits it
      // (seen at the gas apron edge, and at the bottom-left corner at pace
      // before the corner braking above). Crawling through the turn closes
      // the gap. (Mirror of update_ai in server.py.)
      targetSpeed = Math.min(targetSpeed, AI_ADHERE_SPEED)
        * Phaser.Math.Clamp(1 - Math.abs(diff) * 0.7, 0.3, 1);
    }
    ai.speed += (targetSpeed - ai.speed) * Math.min(1, dt * 2.5);
    ai.vx = Math.sin(ai.heading) * ai.speed;
    ai.vy = -Math.cos(ai.heading) * ai.speed;
    if (ai.kx == null) { ai.kx = 0; ai.ky = 0; }
    ai.container.x += (ai.vx + ai.kx) * dt;
    ai.container.y += (ai.vy + ai.ky) * dt;
    // cannon knock decays quickly; the car steers itself back onto the loop
    const knock = Math.exp(-3.5 * dt);
    ai.kx *= knock;
    ai.ky *= knock;
    ai.container.rotation = ai.heading;

    // repair sheen (§6.8): the damage tint tracks the bar while the car is
    // under service, so a repaired car comes out clean
    if (ai.brain.servicing) {
      if (ai.damage > 0.6) ai.sprite.setTint(0xb0a090);
      else if (ai.damage > 0.02) ai.sprite.setTint(0xd8c8b8);
      else ai.sprite.clearTint();
    }

    if (ai.crashCooldown > 0) ai.crashCooldown -= dt;
  }

  // AI-AI separation so they do not stack on the loop. Cars are 22x36 px:
  // 26 interleaved bumpers into tails (the server uses the same 42).
  const TRAF_SEP = 42;
  for (let i = 0; i < traffic.length; i++) {
    for (let j = i + 1; j < traffic.length; j++) {
      const a = traffic[i], b = traffic[j];
      const dx = b.container.x - a.container.x;
      const dy = b.container.y - a.container.y;
      const d = Math.hypot(dx, dy);
      if (d < TRAF_SEP && d > 0) {
        const push = (TRAF_SEP - d) / 2;
        const ux = dx / d, uy = dy / d;
        a.container.x -= ux * push;
        a.container.y -= uy * push;
        b.container.x += ux * push;
        b.container.y += uy * push;

        // hard AI-vs-AI contact damages both cars
        const rel = Math.hypot(a.vx - b.vx, a.vy - b.vy);
        if (rel > 100 && (a.crashCooldown <= 0 || b.crashCooldown <= 0)) {
          const cx = (a.container.x + b.container.x) / 2;
          const cy = (a.container.y + b.container.y) / 2;
          if (scene.crashBurst) {
            scene.crashBurst.emitParticleAt(cx, cy, 10);
          }
          // the crash is audible to whichever local seat is nearest
          if (window.DustAudio && locals.length) {
            let nearest = null;
            let nd = Infinity;
            for (const local of locals) {
              const dd = Math.hypot(cx - local.player.container.x, cy - local.player.container.y);
              if (dd < nd) { nd = dd; nearest = local; }
            }
            if (nearest && nd < 700) {
              const px = cx - nearest.player.container.x;
              const py = cy - nearest.player.container.y;
              DustAudio.crash(rel, {
                carKey: a.key,
                volume: Math.max(0.08, Math.pow(1 - nd / 700, 1.5)),
                pan: Phaser.Math.Clamp(px / 380, -1, 1),
              });
            }
          }
          // damage BOTH cars whenever the pair gate passed (at least one
          // ready) — the server's exact rule (server.py update_ai). The old
          // per-car skip made offline AI accumulate damage slower than the
          // server would, so the two sims drifted apart
          for (const hit of [a, b]) {
            hit.crashCooldown = 0.8;
            hit.damage = Math.min(1, hit.damage + Math.min(0.2, rel / 2600));
            hit.cruise = Math.max(45, hit.baseCruise * (1 - hit.damage * 0.35));
            hit.sprite.setTint(hit.damage > 0.6 ? 0xb0a090 : 0xd8c8b8);
          }
        }
      }
    }
  }
}

// ---------------------------------------------------------------- parked cars

function createParkedCars(scene) {
  const list = [];
  // showroom labels: the swap banner no longer lists the cars, so each
  // display car carries its own tag — the number floats above it and the
  // name is painted on the ground below, both in the HUD pixel face
  const numBy = new Map(ROSTER.map((c, i) => [c.key, i + 1]));
  for (const p of PARKED_CARS) {
    scene.add.ellipse(p.x + 2, p.y + 3, 24, 34, 0x000000, 0.16)
      .setDepth(3).setRotation(p.rotation || 0);
    const img = scene.add.image(p.x, p.y, p.key || 'parked_car').setDepth(4)
      .setScale(CAR_BASE_SCALE);
    img.setRotation(p.rotation || 0);
    const n = numBy.get(p.key);
    if (n) {
      const car = ROSTER[n - 1];
      scene.add.text(p.x, p.y - 32, String(n), {
        fontFamily: 'RacerHud, monospace', fontSize: '10px', color: '#f0e2c0',
        shadow: { offsetX: 2, offsetY: 2, color: '#1f1a14', blur: 0, stroke: true },
      }).setOrigin(0.5).setDepth(5);
      scene.add.text(p.x, p.y + 32, car.name.toUpperCase(), {
        fontFamily: 'RacerHud, monospace', fontSize: '8px', color: '#ffe066',
        shadow: { offsetX: 1, offsetY: 1, color: '#1f1a14', blur: 0, stroke: true },
      }).setOrigin(0.5).setDepth(2);
    }
    list.push({ x: p.x, y: p.y, sprite: img, key: p.key || 'parked_car', radius: 14 });
  }
  return list;
}