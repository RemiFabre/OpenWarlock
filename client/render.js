// Canvas rendering: lava sea, obsidian platform, warlocks, projectiles, FX.

import { ARENA, PLAYER, ROUND, SPELLS, ELEMENTS, AVATARS, isAvatarArt, teamTint, AVATAR_GOLD } from '../shared/constants.js';
import { rankTeams } from '../shared/sim.js';
import { itemFxAt } from '../shared/items.js';
import { currentLevel } from './music.js';
import { drawKnight, forgetKnights, knightLoaded } from './knight.js';
import { drawWizard, forgetWizards } from './wizard.js';

// Issue #14 (Sam v8): the arena artwork is the world's backdrop. It is DECOR:
// nothing here feeds geometry. The arena radius, the shrink, the pillars and
// every hitbox stay exactly what the simulation says they are.
// v21 (Ju): Sam's still floor art (assets/ui/arena/floor.png) is replaced by
// the moving lava in drawBackdrop; v21.3 (Ju: "copie-colle mon image"): the
// base layer IS his image now (UI regions cloned out), with motion painted on
// top. The v21.2 Voronoi magma stays as the load-time fallback.
const LAVA_SEA = new Image();
LAVA_SEA.src = new URL('../assets/ui/arena/lava-sea.jpg', import.meta.url).href;
let lastDrawAt = 0;
let seenProjectiles = new Set();
const lastHp = new Map();
const BLANK_FACE = new Image();
BLANK_FACE.src = new URL('../assets/ui/portraits/placeholder.png', import.meta.url).href;
const ROUND_ART = {};
for (const k of ['victory', 'defeat', 'gold']) {
  const img = new Image();
  img.src = new URL(`../assets/ui/arena/${k}.png`, import.meta.url).href;
  ROUND_ART[k] = img;
}
// cover-fit: fill the viewport, keep the aspect, centre the overflow

// Issue #14 (Sam v5): warlocks wear their illustrated avatar in the arena. The
// tiles are decoded once, lazily, and drawn CLIPPED to the warlock's disc: the
// tile carries its own frame, which at this size would read as a smudge. A face
// still loading (or an avatar outside the roster, e.g. a co-op unit) falls back
// to the old text draw, so a warlock is never faceless.
const AVATAR_IMG = new Map();
function avatarImage(name) {
  if (!isAvatarArt(name)) return null;
  let img = AVATAR_IMG.get(name);
  if (!img) {
    img = new Image();
    img.src = new URL(`../assets/ui/avatars/${name}.png`, import.meta.url).href;
    AVATAR_IMG.set(name, img);
  }
  return img.complete && img.naturalWidth ? img : null;
}
// warm the cache at load so the first round is not a wave of pop-in
for (const a of AVATARS) avatarImage(a);

// Sky-bolt tint per spell level (round 17 §2: the color shift IS the level
// read): pale electric blue, deeper blue, storm violet. "r, g, b" strings.
const BOLT_TINTS = ['165, 220, 255', '110, 190, 255', '195, 160, 255'];

// Genki (issue #12): stage tints; spirit blue, then the pillar-smasher gold,
// then the unstoppable magenta. Index = stage.
const GENKI_TINTS = ['140, 210, 255', '255, 205, 80', '255, 90, 230'];

// Precomputed drifting lava blobs (deterministic, just for looks).
const BLOBS = [];
for (let i = 0; i < 14; i++) {
  BLOBS.push({
    a: (i / 14) * Math.PI * 2,
    r: 0.55 + 0.45 * ((i * 7919) % 100) / 100,
    speed: 0.05 + 0.12 * ((i * 104729) % 100) / 100,
    size: 0.18 + 0.3 * ((i * 1299709) % 100) / 100,
    phase: i * 2.39996,
  });
}

export function makeView(canvas) {
  const back = document.createElement('canvas'); // low-res backdrop layer
  return {
    canvas, ctx: canvas.getContext('2d'),
    back, bctx: back.getContext('2d'),
    w: 0, h: 0, scale: 1, cx: 0, cy: 0,
    // v15 (Ju): the WC3-style tilted camera. World y is squashed by `tilt`
    // when projected; upright billboards (bodies, pillar heights, bars) are
    // drawn vertically at the projected position. 1 = the old flat top-down.
    tilt: 0.75,
    arenaR: ARENA.START_RADIUS,   // this game's un-shrunk arena (round 21.2)
    // the camera frames the WHOLE arena, whatever size this game rolled
    fitArena(R) {
      const r = Number.isFinite(+R) && +R > 0 ? +R : ARENA.START_RADIUS;
      if (r === this.arenaR) return;
      this.arenaR = r;
      this.scale = Math.min(this.w, this.h / this.tilt) / (2 * (r + 9));
    },
    resize() {
      const dpr = Math.min(1.5, window.devicePixelRatio || 1);
      this.w = window.innerWidth; this.h = window.innerHeight;
      canvas.width = this.w * dpr; canvas.height = this.h * dpr;
      canvas.style.width = this.w + 'px'; canvas.style.height = this.h + 'px';
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      this.cx = this.w / 2; this.cy = this.h / 2;
      this.scale = Math.min(this.w, this.h / this.tilt) / (2 * (this.arenaR + 9));
      // backdrop renders at ~1/3 resolution and is stretched up; the image,
      // wash and lava-blob gradients are by far the most expensive paints
      // the back layer only carries the lava-blob gradients now (the level
      // art is drawn full-res on the main canvas; one cheap drawImage)
      back.width = Math.max(160, Math.round(this.w / 3));
      back.height = Math.max(100, Math.round(this.h / 3));
    },
    sx(x) { return this.cx + x * this.scale; },
    sy(y) { return this.cy + y * this.scale * this.tilt; },
  };
}

const fin = Number.isFinite;
const TAU = Math.PI * 2;

// Elemental fireball core colors (elemental mode; ember/none keep the classic orange).
const ELEM_CORE = {
  frost: '#8fd8ff', malady: '#8fe08f', gale: '#e6f2ff', midas: '#ffd76a', terra: '#c8935a',
  // anger: the red ball IS the brand; the core shifts hard toward red
  anger: '#ff5040',
  // round 12: a piercing ghost ball reads as pale and cold, a vampire ball as
  // arterial red
  ghost: '#dcd6ff', vampire: '#e0405a',
  // issue #13 v6 (Ju): the storm ball reads white-gold, the dark ball violet
  chainball: '#fff2b8', umbra: '#a276ff',
};

// Round 17 §12: the fireball is ONE additive stack of layers, in draw order:
//   base ball (terra sizes it, the strongest rider tints it)
//   → element accents (one per element the ball carries, they compose)
//   → element accents compose freely (no event overlay since round 24).
// (The old momentum tier wings are GONE. Remi: the giant tier balls LOOKED
// like they hit but didn't. Every accent stays near the true hitbox radius.)
// Both readings matter: the owner sees the build they bought fly, a defender
// reads what is coming at them. Accents are cheap strokes on purpose; this
// runs per projectile per frame, so no gradients and no allocations here.
const ACCENTS = {
  // issue #13 v6 (Ju): Storm and Dark are element AXES now — their tells
  // compose on whatever ball carries them, like every other accent.
  // storm: crackling white-gold sparks jittering off the body
  chainball: (ctx, x, y, r, lv, ang, t) => {
    ctx.strokeStyle = 'rgba(255, 245, 200, 0.9)';
    ctx.lineWidth = 1.5;
    for (let i = 0; i < 1 + lv; i++) {
      const a2 = t * 16 + i * 2.6;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + Math.cos(a2) * r * 2.2, y + Math.sin(a2) * r * 2.2);
      ctx.stroke();
    }
  },
  // dark: a violet corona eating the light around the ball
  umbra: (ctx, x, y, r, lv, ang, t) => {
    const halo = ctx.createRadialGradient(x, y, r * 0.6, x, y, r * 2.2);
    halo.addColorStop(0, 'rgba(30, 8, 50, 0.85)');
    halo.addColorStop(0.6, 'rgba(90, 40, 160, 0.45)');
    halo.addColorStop(1, 'rgba(90, 40, 160, 0)');
    ctx.fillStyle = halo;
    ctx.beginPath(); ctx.arc(x, y, r * 2.2, 0, TAU); ctx.fill();
  },
  // damage axis: hot sparks shedding off the back
  ember: (ctx, x, y, r, lv, ang, t) => {
    ctx.fillStyle = 'rgba(255, 214, 120, 0.9)';
    for (let i = 0; i < lv + 1; i++) {
      const d = r * (2.1 + i * 1.2) + r * 0.5 * Math.sin(t * 17 + i * 2);
      const off = r * 0.7 * Math.sin(t * 11 + i * 3);
      ctx.beginPath();
      ctx.arc(x - Math.cos(ang) * d - Math.sin(ang) * off,
        y - Math.sin(ang) * d + Math.cos(ang) * off, r * 0.22, 0, TAU);
      ctx.fill();
    }
  },
  // size axis: a gritty rock shell, tumbling
  terra: (ctx, x, y, r, lv, ang, t) => {
    ctx.strokeStyle = 'rgba(150, 96, 48, 0.95)';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    for (let i = 0; i <= 7; i++) {
      const a = (i / 7) * TAU + t * 1.4;
      const rr = r * (1.5 + 0.2 * Math.sin(i * 2.4));
      const px = x + Math.cos(a) * rr, py = y + Math.sin(a) * rr;
      if (i) ctx.lineTo(px, py); else ctx.moveTo(px, py);
    }
    ctx.stroke();
  },
  // push axis: wind curls peeling off the sides
  gale: (ctx, x, y, r, lv, ang, t) => {
    ctx.strokeStyle = 'rgba(230, 242, 255, 0.6)';
    ctx.lineWidth = 1.4;
    const wob = 0.25 * Math.sin(t * 7);
    for (let s = -1; s <= 1; s += 2) {
      ctx.beginPath();
      ctx.arc(x - Math.cos(ang) * r * 1.5, y - Math.sin(ang) * r * 1.5,
        r * (1.3 + 0.3 * lv), ang + s * (0.5 + wob), ang + s * 2.3, s < 0);
      ctx.stroke();
    }
  },
  // cadence axis: rune arcs spinning fast around the ball
  arcane: (ctx, x, y, r, lv, ang, t) => {
    ctx.strokeStyle = 'rgba(196, 150, 255, 0.8)';
    ctx.lineWidth = 1.5;
    for (let i = 0; i < 3; i++) {
      const a = t * 5 + i * (TAU / 3);
      ctx.beginPath(); ctx.arc(x, y, r * 1.75, a, a + 0.75); ctx.stroke();
    }
  },
  // speed axis: afterimages; the pierce level gets a second one (it goes THROUGH
  // people, and that has to read before it does)
  ghost: (ctx, x, y, r, lv, ang) => {
    const n = lv >= (ELEMENTS.ghost.fx.pierceAtLevel || 3) ? 2 : 1;
    ctx.strokeStyle = n > 1 ? 'rgba(220, 214, 255, 0.5)' : 'rgba(220, 214, 255, 0.25)';
    ctx.lineWidth = 1.5;
    for (let i = 1; i <= n; i++) {
      ctx.beginPath();
      ctx.arc(x - Math.cos(ang) * r * 1.8 * i, y - Math.sin(ang) * r * 1.8 * i,
        r * 1.5, 0, TAU);
      ctx.stroke();
    }
  },
  // slow/stun: ice shards standing off the surface
  frost: (ctx, x, y, r, lv, ang, t) => {
    ctx.strokeStyle = 'rgba(143, 216, 255, 0.9)';
    ctx.lineWidth = 1.6;
    const n = 4 + lv;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * TAU + t * 1.8;
      ctx.beginPath();
      ctx.moveTo(x + Math.cos(a) * r * 1.05, y + Math.sin(a) * r * 1.05);
      ctx.lineTo(x + Math.cos(a) * r * 1.85, y + Math.sin(a) * r * 1.85);
      ctx.stroke();
    }
  },
  // the contagion: sickly droplets shedding off the back of the ball
  malady: (ctx, x, y, r, lv, ang, t) => {
    ctx.fillStyle = 'rgba(120, 224, 120, 0.85)';
    for (let i = 0; i < 2 + lv; i++) {
      const ph = (t * 1.5 + i * 0.37) % 1;
      const d = r * (1.4 + 2.6 * ph);
      ctx.beginPath();
      ctx.arc(x - Math.cos(ang) * d, y - Math.sin(ang) * d + r * 2.2 * ph,
        r * 0.27 * (1 - 0.5 * ph), 0, TAU);
      ctx.fill();
    }
  },
  // the gold mark: sparkles orbiting the ball
  midas: (ctx, x, y, r, lv, ang, t) => {
    ctx.strokeStyle = 'rgba(255, 215, 106, 0.95)';
    ctx.lineWidth = 1.4;
    for (let i = 0; i < 2 + lv; i++) {
      const a = t * 3 + i * 2.1;
      const px = x + Math.cos(a) * r * 2.1, py = y + Math.sin(a) * r * 2.1;
      const s = r * 0.45 * (0.6 + 0.4 * Math.sin(t * 9 + i));
      ctx.beginPath();
      ctx.moveTo(px - s, py); ctx.lineTo(px + s, py);
      ctx.moveTo(px, py - s); ctx.lineTo(px, py + s);
      ctx.stroke();
    }
  },
  // the "I own vampire" tell: an arterial crescent riding every ball (round
  // 24: hits bank blood marks; the feast ring around the BODY is the loud part)
  vampire: (ctx, x, y, r, lv, ang) => {
    ctx.strokeStyle = 'rgba(224, 64, 90, 0.8)';
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(x, y, r * 1.45, ang + 2.2, ang + 4.1); ctx.stroke();
  },
  // the mark hunt: hot red embers orbiting TIGHT to the ball. Honest by design
  // (the drawEngorged bar): the red core + these accents never claim more than
  // ~the true hitbox radius, unlike the old momentum wings.
  anger: (ctx, x, y, r, lv, ang, t) => {
    ctx.fillStyle = 'rgba(255, 90, 70, 0.9)';
    for (let i = 0; i < 2 + lv; i++) {
      const a = t * 6 + i * (TAU / (2 + lv));
      const d = r * (0.85 + 0.25 * Math.sin(t * 9 + i * 2));
      ctx.beginPath();
      ctx.arc(x + Math.cos(a) * d, y + Math.sin(a) * d, r * 0.18, 0, TAU);
      ctx.fill();
    }
  },
};

// v12 (Ju): hovering a spell's card/bar slot previews its reach as a ring
// around your own warlock. null = nothing previewed. {range} in world units.
let rangePreview = null;
export function setRangePreview(p) { rangePreview = p; }

export function draw(view, vs, fx, myId, moveMark, now, bubbles = []) {
  if (vs) view.fitArena(vs.startRadius);   // arena size is per-game (round 21.2)
  const { ctx, w, h, scale } = view;
  const t = now / 1000;

  // Round-end art reveal: while the roundEnd banner shows, the whole world
  // (lava, platform, players) fades away over 0.6 s and the level art is
  // shown fully for the remaining ~3 s.
  const reveal = vs && vs.phase === 'roundEnd' && Number.isFinite(vs.phaseT)
    ? Math.min(1, Math.max(0, (ROUND.SUMMARY_TIME - vs.phaseT) / 0.6))
    : 0;
  const worldAlpha = 1 - reveal;

  // --- backdrop: base + level art at FULL resolution on the main canvas
  // (the art used to live on the 1/3-res layer and came out visibly blurry;
  // a single full-res drawImage is cheap; the gradients were the expensive
  // part, and those stay on the low-res layer below) ---
  ctx.globalAlpha = 1;
  ctx.fillStyle = '#2b0800';
  ctx.fillRect(0, 0, w, h);
  try {
    const lv = currentLevel();
    if (lv && lv.image) {
      const img = lv.image;
      // "dezoomed" between cover and contain; expands to the full picture
      // (contain) during the round-end reveal
      const coverS = Math.max(w / img.naturalWidth, h / img.naturalHeight);
      const containS = Math.min(w / img.naturalWidth, h / img.naturalHeight);
      const base = Math.max(containS, Math.sqrt(coverS * containS));
      const sc = base + (containS - base) * reveal;
      const dw = img.naturalWidth * sc, dh = img.naturalHeight * sc;
      ctx.globalAlpha = 0.22 + 0.72 * reveal;
      ctx.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh);
      ctx.globalAlpha = 1;
      ctx.fillStyle = `rgba(16, 6, 2, ${0.35 * worldAlpha})`;
      ctx.fillRect(0, 0, w, h);
    }
  } catch { /* a broken image must never break the frame */ }

  // --- the MOVING lava background (v21, Ju: "l'image du fond soit une image
  // de lave en mouvement"). Sam's still floor art is replaced by a procedural
  // molten sea, painted small on the offscreen back canvas and stretched up
  // (the blur of the upscale IS the molten softness). It does not fade with
  // the world: when a round ends and the world dissolves, the sea remains.
  drawBackdrop(view, 1, t);
  ctx.drawImage(view.back, 0, 0, w, h);

  if (worldAlpha <= 0.01) { drawWorldDone(view, vs, fx, myId, now); return; }
  ctx.globalAlpha = worldAlpha;

  if (!vs) return;
  const R = (fin(vs.arenaRadius) ? vs.arenaRadius : ARENA.START_RADIUS) * scale;
  const R0 = fin(vs.startRadius) ? vs.startRadius : ARENA.START_RADIUS; // un-shrunk
  const players = Array.isArray(vs.players) ? vs.players : [];
  const projectiles = Array.isArray(vs.projectiles) ? vs.projectiles : [];
  const T = view.tilt;   // v15: ground shapes squash by this under the camera
  // ---- v9 (Sam): what the animated character needs to REACT to, all of it read
  // off state the game already sends. Nothing here can change the game.
  // v12 (Ju): Sam's animated knight is OFF (flip to knightLoaded() to bring
  // it back). v15 (Ju): the body is the procedural SORCERER instead; set
  // wizardBodies = false to fall back to the flat colour disc + face.
  const knightReady = false && knightLoaded();
  const wizardBodies = true;
  const kdt = Math.min(0.1, Math.max(0, (now - (lastDrawAt || now)) / 1000));   // real SECONDS per frame
  lastDrawAt = now;
  const casters = new Set();     // a projectile of theirs appeared this frame
  const hurtNow = new Set();     // their hp went down since the last frame
  if (knightReady || wizardBodies) {
    const live = new Set();
    for (const pr of projectiles) {
      live.add(pr.id);
      if (pr.owner != null && !seenProjectiles.has(pr.id)) casters.add(pr.owner);
    }
    seenProjectiles = live;
    for (const p of players) {
      if (!p || p.id == null) continue;
      const was = lastHp.get(p.id);
      if (was != null && fin(p.hp) && p.hp < was - 0.01) hurtNow.add(p.id);
      lastHp.set(p.id, fin(p.hp) ? p.hp : was);
    }
    const liveIds = new Set(players.map((p) => p && p.id).filter(Boolean));
    forgetKnights(liveIds);
    forgetWizards(liveIds);
  }
  // my team number, for the ally ring on the bodies below (round 21.3)
  const myTeam = vs.me && vs.me.team != null ? vs.me.team : null;

  // --- the living lava (v16, Ju: "mets du mouvement sur la lave") ---
  // A stateless particle pass in the annulus around the slab: bubbles that
  // swell and pop, embers drifting off the surface, and two slow flow arcs.
  // Everything derives from (index, now), so there is no state to leak and a
  // seek/rewind can never desync it. On the lava PLANE, so it squashes.
  ctx.save();
  ctx.translate(view.cx, view.cy); ctx.scale(1, T); ctx.translate(-view.cx, -view.cy);
  {
    const t2 = now / 1000;
    for (let i = 0; i < 42; i++) {
      const h1 = Math.sin(i * 127.13) * 0.5 + 0.5;   // stable pseudo-randoms
      const h2 = Math.sin(i * 311.7) * 0.5 + 0.5;
      const h3 = Math.sin(i * 74.3) * 0.5 + 0.5;
      const ang = h1 * Math.PI * 2 + t2 * 0.03 * (h2 - 0.5);
      const rad = R * (1.06 + 0.42 * h2);
      const bx = view.cx + Math.cos(ang) * rad;
      const by = view.cy + Math.sin(ang) * rad;
      const period = 1.6 + h3 * 2.6;
      const ph = ((t2 + h1 * 37) % period) / period;   // 0..1 bubble life
      if (i % 3 === 2) {
        // ember: rises off the surface and fades (counter-squash its rise so
        // it still climbs on SCREEN, not along the plane)
        const rise = ph * 18;
        ctx.fillStyle = `rgba(255, ${170 + 60 * h2 | 0}, 60, ${0.5 * (1 - ph)})`;
        ctx.beginPath(); ctx.arc(bx + Math.sin(ph * 9 + i) * 3, by - rise / T, 1.4 + h3, 0, Math.PI * 2);
        ctx.fill();
      } else {
        // bubble: swells then bursts into a brief ring
        const sw = ph < 0.8 ? ph / 0.8 : 0;
        const rr = (3 + 6.5 * h3) * (0.4 + 0.6 * sw);
        if (ph < 0.8) {
          ctx.fillStyle = `rgba(255, 130, 45, ${0.35 + 0.25 * sw})`;
          ctx.beginPath(); ctx.arc(bx, by, rr, 0, Math.PI * 2); ctx.fill();
          ctx.fillStyle = `rgba(255, 230, 170, ${0.35 * sw})`;
          ctx.beginPath(); ctx.arc(bx - rr * 0.3, by - rr * 0.3, rr * 0.35, 0, Math.PI * 2); ctx.fill();
        } else {
          const pop = (ph - 0.8) / 0.2;
          ctx.strokeStyle = `rgba(255, 200, 120, ${0.5 * (1 - pop)})`;
          ctx.lineWidth = 1.2;
          ctx.beginPath(); ctx.arc(bx, by, rr * (1 + pop * 1.6), 0, Math.PI * 2); ctx.stroke();
        }
      }
    }
    // two slow counter-rotating flow arcs hugging the slab: the current
    for (let k = 0; k < 2; k++) {
      const dir = k === 0 ? 1 : -1;
      const off = t2 * 0.12 * dir + k * 2.1;
      ctx.strokeStyle = `rgba(255, 120, 40, ${0.28 + 0.10 * Math.sin(t2 + k)})`;
      ctx.lineWidth = 5;
      ctx.setLineDash([R * 0.16, R * 0.24]);
      ctx.beginPath(); ctx.arc(view.cx, view.cy, R * (1.10 + k * 0.10), off, off + Math.PI * 2); ctx.stroke();
      ctx.setLineDash([]);
    }
  }
  ctx.restore();

  // --- set dressing (v17, Ju: "plante le décor") ---
  // Stateless props in the lava annulus, derived from (index) only, so every
  // game shows the same scene and nothing desyncs. All DECORATIVE, all outside
  // the play area: obsidian spikes (upright billboards), charred rib cages
  // half-sunk in the lava, ember cracks licking the slab's rim.
  {
    const t3 = now / 1000;
    for (let i = 0; i < 14; i++) {
      const h1 = Math.sin(i * 91.7) * 0.5 + 0.5;
      const h2 = Math.sin(i * 217.3) * 0.5 + 0.5;
      const ang = (i / 14) * Math.PI * 2 + h1 * 0.4;
      const rad = R * (1.14 + 0.30 * h2);
      const px = view.cx + Math.cos(ang) * rad;
      const py = view.cy + Math.sin(ang) * rad * T;
      if (py < view.cy - R * T * 0.7 && h2 > 0.6) continue;   // keep the far top airy
      if (i % 3 === 0) {
        // a charred rib cage, half-sunk: three fading arcs on the lava plane
        ctx.save();
        ctx.translate(px, py); ctx.scale(1, T); ctx.rotate(h1 * 1.2);
        ctx.strokeStyle = 'rgba(210, 190, 165, 0.4)';
        ctx.lineWidth = 2;
        for (let b2 = 0; b2 < 3; b2++) {
          const br = (7 - b2 * 1.8) * scale * 0.35;
          ctx.beginPath(); ctx.arc(b2 * 4, 0, br, Math.PI * 1.1, Math.PI * 1.9); ctx.stroke();
        }
        ctx.restore();
      } else {
        // an obsidian spike: an upright shard, warm-lit on its lava side
        const hgt = (6 + 8 * h2) * scale * 0.5;
        const wid = (2 + 2 * h1) * scale * 0.4;
        ctx.beginPath();
        ctx.moveTo(px - wid, py);
        ctx.quadraticCurveTo(px - wid * 0.3, py - hgt * 0.6, px + wid * (h1 - 0.5), py - hgt);
        ctx.quadraticCurveTo(px + wid * 0.5, py - hgt * 0.4, px + wid, py);
        ctx.closePath();
        const sg = ctx.createLinearGradient(px - wid, py, px + wid, py);
        sg.addColorStop(0, '#2a201a'); sg.addColorStop(1, '#0e0a08');
        ctx.fillStyle = sg;
        ctx.fill();
        ctx.strokeStyle = `rgba(255, 130, 50, ${0.35 + 0.15 * Math.sin(t3 * 1.5 + i)})`;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(px - wid * 0.8, py - 1);
        ctx.quadraticCurveTo(px - wid * 0.25, py - hgt * 0.55, px + wid * (h1 - 0.5), py - hgt);
        ctx.stroke();
        // its base sits IN the lava: a small glow pool
        ctx.fillStyle = 'rgba(255, 120, 40, 0.25)';
        ctx.beginPath(); ctx.ellipse(px, py, wid * 1.6, wid * 1.6 * T, 0, 0, Math.PI * 2); ctx.fill();
      }
    }
  }

  // --- platform ---
  // v15 (Ju): the whole platform stack is GROUND. One squash transform turns
  // every circle in it into the right ellipse under the tilted camera.
  ctx.save();
  ctx.translate(view.cx, view.cy); ctx.scale(1, T); ctx.translate(-view.cx, -view.cy);
  // ghost of the original arena size
  ctx.strokeStyle = 'rgba(255, 140, 60, 0.10)';
  ctx.lineWidth = 1;
  ctx.beginPath(); ctx.arc(view.cx, view.cy, R0 * scale, 0, Math.PI * 2); ctx.stroke();

  // molten rim (v8, Sam): stronger and wider OUTSIDE the edge...
  // v18 (Ju): ...and it BREATHES, a slow swell like the lava is pushing at it
  const swell = 1 + 0.045 * Math.sin(now / 1100);
  const rim = ctx.createRadialGradient(view.cx, view.cy, R * 0.90, view.cx, view.cy, R * 1.22 * swell);
  rim.addColorStop(0, 'rgba(255, 93, 31, 0)');
  rim.addColorStop(0.42, 'rgba(255, 130, 45, 0.72)');
  rim.addColorStop(0.72, 'rgba(255, 90, 25, 0.34)');
  rim.addColorStop(1, 'rgba(255, 70, 15, 0)');
  ctx.fillStyle = rim;
  ctx.beginPath(); ctx.arc(view.cx, view.cy, R * 1.24 * swell, 0, Math.PI * 2); ctx.fill();

  // v14 (Ju, the 3D pass): the platform is a raised SLAB over the lava. The
  // side is a second disc pushed DOWN; only its bottom crescent shows, and a
  // warm underglow licks its lower edge. Paint only, never geometry.
  const slabDepth = Math.max(8, R * 0.07);
  ctx.fillStyle = '#0a0705';
  ctx.beginPath(); ctx.arc(view.cx, view.cy + slabDepth, R, 0, Math.PI * 2); ctx.fill();
  const under = ctx.createRadialGradient(view.cx, view.cy + slabDepth, R * 0.93,
    view.cx, view.cy + slabDepth, R);
  under.addColorStop(0, 'rgba(255, 110, 40, 0)');
  under.addColorStop(1, 'rgba(255, 120, 45, 0.5)');
  ctx.fillStyle = under;
  ctx.beginPath(); ctx.arc(view.cx, view.cy + slabDepth, R, 0, Math.PI * 2); ctx.fill();

  // the floor: the artwork reads through a calm dark wash, so the play area
  // stays the quietest part of the screen (bodies and balls must win)
  const rock = ctx.createRadialGradient(view.cx, view.cy, 0, view.cx, view.cy, R);
  rock.addColorStop(0, 'rgba(24, 20, 18, 0.80)');
  rock.addColorStop(0.75, 'rgba(20, 17, 15, 0.84)');
  rock.addColorStop(1, 'rgba(14, 11, 10, 0.88)');
  ctx.fillStyle = rock;
  ctx.beginPath(); ctx.arc(view.cx, view.cy, R, 0, Math.PI * 2); ctx.fill();

  // ...and a thin white-hot line just INSIDE the dark edge: the rock is so hot
  // it glows. Kept subtle on purpose; the orange outside stays dominant.
  ctx.save();
  ctx.beginPath(); ctx.arc(view.cx, view.cy, R, 0, Math.PI * 2); ctx.clip();
  const hot = ctx.createRadialGradient(view.cx, view.cy, R * 0.955, view.cx, view.cy, R);
  hot.addColorStop(0, 'rgba(255, 240, 210, 0)');
  hot.addColorStop(0.7, 'rgba(255, 236, 198, 0.22)');
  hot.addColorStop(1, 'rgba(255, 250, 235, 0.55)');
  ctx.fillStyle = hot;
  ctx.beginPath(); ctx.arc(view.cx, view.cy, R, 0, Math.PI * 2); ctx.fill();
  ctx.restore();

  // faint concentric cracks
  ctx.strokeStyle = 'rgba(0,0,0,0.18)';
  for (let i = 1; i <= 3; i++) {
    ctx.beginPath(); ctx.arc(view.cx, view.cy, R * i / 3.4, 0, Math.PI * 2); ctx.stroke();
  }
  ctx.restore();   // end of the ground squash (platform stack)

  // ember cracks licking the slab's rim (v17 set dressing), breathing slowly.
  // Drawn AFTER the floor so they sit on it, inside their own ground squash.
  {
    const t3 = now / 1000;
    ctx.save();
    ctx.translate(view.cx, view.cy); ctx.scale(1, T); ctx.translate(-view.cx, -view.cy);
    for (let i = 0; i < 7; i++) {
      const h1 = Math.sin(i * 53.9) * 0.5 + 0.5;
      const a0 = (i / 7) * Math.PI * 2 + h1;
      const glow = 0.25 + 0.15 * Math.sin(t3 * 1.2 + i * 2);
      ctx.strokeStyle = `rgba(255, 140, 50, ${glow})`;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      let cr = R * 0.995;
      ctx.moveTo(view.cx + Math.cos(a0) * cr, view.cy + Math.sin(a0) * cr);
      for (let s2 = 1; s2 <= 3; s2++) {
        cr -= R * (0.02 + 0.02 * Math.sin(i * 7 + s2 * 3));
        const aa = a0 + s2 * 0.02 * (h1 > 0.5 ? 1 : -1);
        ctx.lineTo(view.cx + Math.cos(aa) * cr, view.cy + Math.sin(aa) * cr);
      }
      ctx.stroke();
    }
    ctx.restore();
  }

  // Broken ground (24.1): meteor craters are open lava. Radius-TRUE (the burn
  // edge IS the drawn edge), molten core breathing on the lava's own slow
  // clock, with a dark crusted lip so it reads as a HOLE in the rock, not a
  // decal on top of it.
  for (const c of (Array.isArray(vs.craters) ? vs.craters : [])) {
    if (!fin(c.x) || !fin(c.y) || !fin(c.r)) continue;
    const cx2 = view.sx(c.x), cy2 = view.sy(c.y), cr = c.r * scale;
    const breath = 0.8 + 0.2 * Math.sin(now / 700 + c.x + c.y);
    const g = ctx.createRadialGradient(cx2, cy2, 0, cx2, cy2, cr);
    g.addColorStop(0, `rgba(255, 170, 60, ${0.85 * breath})`);
    g.addColorStop(0.55, `rgba(255, 93, 31, ${0.75 * breath})`);
    g.addColorStop(1, 'rgba(140, 30, 8, 0.9)');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(cx2, cy2, cr, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = 'rgba(20, 10, 6, 0.85)';   // the crusted lip
    ctx.lineWidth = Math.max(1.5, cr * 0.09);
    ctx.beginPath(); ctx.arc(cx2, cy2, cr, 0, Math.PI * 2); ctx.stroke();
  }

  // --- lava portals (round 18, versus only): touch one, surface at the center.
  // Cool-toned vortex so it can never be mistaken for lava FX; the swirl spins
  // so a static frame still reads as "this is a mechanism", not decoration.
  if (vs.mode !== 'coop' && ARENA.PORTALS) {
    const P = ARENA.PORTALS;
    const pd = R0 * P.DIST_FRAC;
    // 24.1: each portal's landing spot (EXIT_DIST past the center on its own
    // line; the four form a cross). A quiet cool-toned floor rune, same
    // palette as the portals so "something arrives here" reads at a glance.
    for (let i = 0; i < P.COUNT; i++) {
      const pa = P.ANGLE + (i / P.COUNT) * Math.PI * 2;
      const ex = view.sx(-Math.cos(pa) * P.EXIT_DIST);
      const ey = view.sy(-Math.sin(pa) * P.EXIT_DIST);
      const er = 0.9 * scale;
      ctx.save();
      ctx.translate(ex, ey); ctx.scale(1, T); ctx.translate(-ex, -ey);   // ground squash
      ctx.strokeStyle = 'rgba(140, 220, 255, 0.28)';
      ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(ex, ey, er, 0, Math.PI * 2); ctx.stroke();
      const dg = er * 0.42;                  // an "x" inside (Remi: not a "+")
      ctx.beginPath();
      ctx.moveTo(ex - dg, ey - dg); ctx.lineTo(ex + dg, ey + dg);
      ctx.moveTo(ex - dg, ey + dg); ctx.lineTo(ex + dg, ey - dg);
      ctx.stroke();
      ctx.restore();
    }
    for (let i = 0; i < P.COUNT; i++) {
      const pa = P.ANGLE + (i / P.COUNT) * Math.PI * 2;
      const x = view.sx(Math.cos(pa) * pd), y = view.sy(Math.sin(pa) * pd);
      const pr = P.RADIUS * scale;
      ctx.save();
      ctx.translate(x, y); ctx.scale(1, T); ctx.translate(-x, -y);   // ground squash
      const g = ctx.createRadialGradient(x, y, 0, x, y, pr * 1.7);
      g.addColorStop(0, 'rgba(8, 12, 28, 0.95)');   // dark well
      g.addColorStop(0.6, 'rgba(45, 95, 170, 0.45)');
      g.addColorStop(1, 'rgba(45, 95, 170, 0)');
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(x, y, pr * 1.7, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = 'rgba(140, 220, 255, 0.85)';
      ctx.lineWidth = Math.max(1.5, pr * 0.22);
      const spin = t * 1.6 + i * Math.PI / 2;
      for (let k = 0; k < 3; k++) {
        const o = spin + k * (Math.PI * 2 / 3);
        ctx.beginPath(); ctx.arc(x, y, pr, o, o + Math.PI / 2); ctx.stroke();
      }
      ctx.restore();
    }
  }

  // --- pillars: obsidian columns; sunken ones melt dimly under the lava ---
  // issue #13 (Ju v4): vomit puddles — misshapen, proudly so. Eight wobble
  // points seeded off the puddle's position keep the shape stable per puddle
  // (a re-rolled wobble every frame reads as boiling, not as a puddle).
  const puddles = Array.isArray(vs.puddles) ? vs.puddles : [];
  for (const pu of puddles) {
    if (!pu || !fin(pu.x) || !fin(pu.y) || !fin(pu.r)) continue;
    const x = view.sx(pu.x), y = view.sy(pu.y);
    const rr = pu.r * scale;
    const alpha = 0.5 + 0.35 * (fin(+pu.a) ? +pu.a : 1);
    ctx.save();
    ctx.translate(x, y); ctx.scale(1, T); ctx.translate(-x, -y);   // ground squash
    ctx.globalAlpha *= alpha;
    ctx.fillStyle = '#5a6b1f';
    ctx.strokeStyle = 'rgba(150, 170, 60, 0.8)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    for (let i = 0; i <= 8; i++) {
      const ang = (i / 8) * TAU;
      const seed = Math.sin(pu.x * 13.7 + pu.y * 7.3 + i * 5.1);
      const wr = rr * (0.78 + 0.22 * Math.abs(seed));
      const px = x + Math.cos(ang) * wr, py = y + Math.sin(ang) * wr;
      if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    }
    ctx.closePath(); ctx.fill(); ctx.stroke();
    ctx.font = `${Math.max(10, Math.round(rr * 0.5))}px sans-serif`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.globalAlpha *= 0.8;
    ctx.fillText('🤮', x, y);
    ctx.restore();
  }

  // issue #11 (Ju v3): destroyed ground — the floor is simply GONE. A void
  // down to the lava's glow, with a cracked ember rim so the edge reads as
  // a hard boundary (you cannot walk in or across).
  const holes = Array.isArray(vs.holes) ? vs.holes : [];
  for (const h of holes) {
    if (!h || !fin(h.x) || !fin(h.y) || !fin(h.r)) continue;
    const x = view.sx(h.x), y = view.sy(h.y);
    const hr = h.r * scale;
    ctx.save();
    ctx.translate(x, y); ctx.scale(1, T); ctx.translate(-x, -y);   // ground squash
    const pit = ctx.createRadialGradient(x, y, 0, x, y, hr);
    pit.addColorStop(0, '#160503');
    pit.addColorStop(0.75, '#2a0a04');
    pit.addColorStop(1, '#57140a');
    ctx.fillStyle = pit;
    ctx.beginPath(); ctx.arc(x, y, hr, 0, TAU); ctx.fill();
    // molten glow breathing at the bottom of the pit
    const pulse = 0.35 + 0.2 * Math.abs(Math.sin(now / 700 + h.x));
    const glow = ctx.createRadialGradient(x, y, 0, x, y, hr * 0.8);
    glow.addColorStop(0, `rgba(255, 93, 31, ${pulse})`);
    glow.addColorStop(1, 'rgba(255, 93, 31, 0)');
    ctx.fillStyle = glow;
    ctx.beginPath(); ctx.arc(x, y, hr * 0.8, 0, TAU); ctx.fill();
    // v14 (Ju, the 3D pass): the pit has WALLS. The near (upper) inner edge
    // hangs a shadow, the far (lower) inner lip catches the lava light: the
    // eye reads depth instead of a flat decal.
    ctx.save();
    ctx.beginPath(); ctx.arc(x, y, hr, 0, TAU); ctx.clip();
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.75)';
    ctx.lineWidth = hr * 0.34;
    ctx.beginPath(); ctx.arc(x, y + hr * 0.10, hr * 0.92, Math.PI * 1.05, Math.PI * 1.95); ctx.stroke();
    ctx.strokeStyle = 'rgba(255, 150, 60, 0.35)';
    ctx.lineWidth = hr * 0.2;
    ctx.beginPath(); ctx.arc(x, y - hr * 0.08, hr * 0.9, Math.PI * 0.15, Math.PI * 0.85); ctx.stroke();
    ctx.restore();
    ctx.strokeStyle = 'rgba(255, 120, 50, 0.7)';
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(x, y, hr, 0, TAU); ctx.stroke();
    // v11 (Ju): a crater that won the permanence roll wears a cracked GOLD rim,
    // so you can tell at a glance which scars outlive the round.
    if (h.perm) {
      ctx.strokeStyle = 'rgba(255, 214, 102, 0.9)';
      ctx.lineWidth = 3;
      ctx.setLineDash([hr * 0.32, hr * 0.16]);
      ctx.beginPath(); ctx.arc(x, y, hr * 0.92, 0, TAU); ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.restore();
  }

  const pillars = Array.isArray(vs.pillars) ? vs.pillars : [];
  for (const pil of pillars) {
    if (!pil || !fin(pil.x) || !fin(pil.y) || !fin(pil.r)) continue;
    const x = view.sx(pil.x), y = view.sy(pil.y);
    const pr = pil.r * scale;
    if (pil.sunk) {
      // mostly swallowed: a dark stub in a dim ember glow, pulsing slightly
      const pulse = 0.75 + 0.25 * Math.sin(t * 3 + pil.x + pil.y);
      const g = ctx.createRadialGradient(x, y, 0, x, y, pr * 1.15);
      g.addColorStop(0, `rgba(255, 130, 45, ${0.30 * pulse})`);
      g.addColorStop(0.6, `rgba(190, 55, 10, ${0.18 * pulse})`);
      g.addColorStop(1, 'rgba(120, 20, 0, 0)');
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(x, y, pr * 1.15, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = 'rgba(28, 18, 14, 0.6)';
      ctx.beginPath(); ctx.arc(x, y, pr * 0.5, 0, Math.PI * 2); ctx.fill();
    } else if (pil.tree) {
      // v18 (Ju): a DEAD TREE wearing the pillar's exact mechanics. The
      // collision circle is the trunk's base; everything above is paint.
      const th = pr * 3.8;
      const lean = Math.sin(pil.x * 12.9 + pil.y * 7.1) * 0.22;   // stable per position
      const sway = Math.sin(now / 1400 + pil.x) * 0.015;          // barely-alive creak
      // v18.1 (Ju: "on ne voit pas assez bien les arbres"): a fire halo at the
      // roots makes the silhouette pop off the dark floor
      const rootGlow = 0.5 + 0.2 * Math.sin(now / 900 + pil.y);
      const rg = ctx.createRadialGradient(x, y, 0, x, y, pr * 2.4);
      rg.addColorStop(0, `rgba(255, 130, 45, ${0.34 * rootGlow})`);
      rg.addColorStop(1, 'rgba(255, 120, 40, 0)');
      ctx.fillStyle = rg;
      ctx.beginPath(); ctx.ellipse(x, y, pr * 2.4, pr * 2.4 * T, 0, 0, Math.PI * 2); ctx.fill();
      // ground shadow + scorched base
      ctx.fillStyle = 'rgba(0,0,0,0.4)';
      ctx.beginPath(); ctx.ellipse(x + pr * 0.3, y + pr * 0.2, pr * 1.3, pr * 0.5, 0, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#2b211a';
      ctx.beginPath(); ctx.ellipse(x, y, pr, pr * T * 0.8, 0, 0, Math.PI * 2); ctx.fill();
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(lean + sway);
      // the trunk: a tapered gnarled shaft with a kink
      ctx.beginPath();
      ctx.moveTo(-pr * 0.55, 0);
      ctx.quadraticCurveTo(-pr * 0.5, -th * 0.45, -pr * 0.2, -th * 0.62);
      ctx.lineTo(-pr * 0.08, -th);
      ctx.lineTo(pr * 0.14, -th * 0.98);
      ctx.quadraticCurveTo(pr * 0.18, -th * 0.5, pr * 0.55, 0);
      ctx.closePath();
      const tg = ctx.createLinearGradient(-pr * 0.5, 0, pr * 0.5, 0);
      tg.addColorStop(0, '#6b5138'); tg.addColorStop(0.6, '#453224'); tg.addColorStop(1, '#241a12');
      ctx.fillStyle = tg;
      ctx.fill();
      ctx.strokeStyle = 'rgba(0,0,0,0.6)';
      ctx.lineWidth = 1.2;
      ctx.stroke();
      // bare branches, two per side, with ember tips that breathe
      ctx.strokeStyle = '#4a3826';
      ctx.lineWidth = Math.max(1.8, pr * 0.2);
      const tips = [];
      for (const [bx, by, ex2, ey2] of [
        [-pr * 0.2, -th * 0.7, -pr * 1.6, -th * 0.95],
        [pr * 0.1, -th * 0.8, pr * 1.35, -th * 1.1],
        [-pr * 0.1, -th * 0.92, -pr * 0.8, -th * 1.3],
        [pr * 0.05, -th * 0.55, pr * 1.1, -th * 0.6],
      ]) {
        ctx.beginPath();
        ctx.moveTo(bx, by);
        ctx.quadraticCurveTo((bx + ex2) / 2, Math.min(by, ey2) - pr * 0.3, ex2, ey2);
        ctx.stroke();
        tips.push([ex2, ey2]);
      }
      const emb = 0.6 + 0.4 * Math.sin(now / 700 + pil.x * 3);
      for (const [ex2, ey2] of tips) {
        const eg = ctx.createRadialGradient(ex2, ey2, 0, ex2, ey2, pr * 0.4);
        eg.addColorStop(0, `rgba(255, 220, 130, ${0.9 * emb})`);
        eg.addColorStop(0.5, `rgba(255, 140, 50, ${0.6 * emb})`);
        eg.addColorStop(1, 'rgba(255, 120, 40, 0)');
        ctx.fillStyle = eg;
        ctx.beginPath(); ctx.arc(ex2, ey2, pr * 0.4, 0, Math.PI * 2); ctx.fill();
      }
      // the lava's warm rim on the trunk's fire side
      ctx.strokeStyle = 'rgba(255, 150, 60, 0.55)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(-pr * 0.5, -pr * 0.1);
      ctx.quadraticCurveTo(-pr * 0.42, -th * 0.45, -pr * 0.18, -th * 0.6);
      ctx.stroke();
      ctx.restore();
    } else {
      // v14 (Ju, the 3D pass): the pillar is an extruded COLUMN. Collision
      // stays the base circle at (x, y); the height is pure paint.
      const h = pr * 1.1;
      // drop shadow toward the lava glow
      ctx.fillStyle = 'rgba(0,0,0,0.4)';
      ctx.beginPath(); ctx.ellipse(x + pr * 0.35, y + pr * 0.35, pr * 1.15, pr * 0.55, 0, 0, Math.PI * 2); ctx.fill();
      // the shaft: two verticals joined by the base and top arcs; side lit
      // warm at the bottom by the lava, near-black at the top
      const side = ctx.createLinearGradient(0, y - h, 0, y + pr * 0.5);
      side.addColorStop(0, '#171310');
      side.addColorStop(0.72, '#241c16');
      side.addColorStop(1, '#3d2317');
      ctx.fillStyle = side;
      ctx.beginPath();
      ctx.moveTo(x - pr, y - h);
      ctx.lineTo(x - pr, y);
      ctx.ellipse(x, y, pr, pr * T, 0, Math.PI, 0, true);   // base bulge (lower half)
      ctx.lineTo(x + pr, y - h);
      ctx.closePath();
      ctx.fill();
      ctx.lineWidth = 1.2;
      ctx.strokeStyle = 'rgba(0,0,0,0.55)';
      ctx.stroke();
      // the TOP face, at (x, y - h): the old obsidian disc, slightly squashed
      const g = ctx.createRadialGradient(x - pr * 0.35, y - h - pr * 0.3, pr * 0.15, x, y - h, pr);
      g.addColorStop(0, '#4a4038');
      g.addColorStop(0.55, '#2a221d');
      g.addColorStop(1, '#14100c');
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.ellipse(x, y - h, pr, pr * T, 0, 0, Math.PI * 2); ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = 'rgba(0,0,0,0.5)';
      ctx.stroke();
      // rim highlight catching the lava light, on the top face
      ctx.strokeStyle = 'rgba(255, 150, 70, 0.3)';
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.ellipse(x, y - h, pr * 0.88, pr * 0.88 * T, 0, Math.PI * 0.6, Math.PI * 1.4); ctx.stroke();
    }
  }

  // --- ground hazards (elemental; no live spawner since round 19): green puddles ---
  const hazards = Array.isArray(vs.hazards) ? vs.hazards : [];
  for (const h of hazards) {
    if (!h || !fin(h.x) || !fin(h.y) || !fin(h.r)) continue;
    const alpha = fin(+h.a) ? Math.max(0, Math.min(1, +h.a)) : 1;
    const x = view.sx(h.x), y = view.sy(h.y);
    ctx.fillStyle = `rgba(110, 200, 90, ${0.10 + 0.16 * alpha})`;
    ctx.beginPath(); ctx.ellipse(x, y, h.r * scale, h.r * scale * T, 0, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = `rgba(130, 220, 110, ${0.25 * alpha})`;
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  // --- meteor telegraphs: a red mark that blinks faster as the rock nears ---
  const meteors = Array.isArray(vs.meteors) ? vs.meteors : [];
  for (const m of meteors) {
    if (!m || !fin(m.x) || !fin(m.y)) continue;
    const tt = fin(+m.t) ? Math.max(0, +m.t) : 0;
    const blink = 0.45 + 0.45 * Math.abs(Math.sin(now / (60 + tt * 220)));
    const x = view.sx(m.x), y = view.sy(m.y);
    const R2 = 6 * scale; // SPELLS.meteor.radius
    ctx.strokeStyle = `rgba(255, 80, 40, ${blink})`;
    ctx.lineWidth = 2.5;
    ctx.setLineDash([6, 6]);
    ctx.beginPath(); ctx.ellipse(x, y, R2, R2 * T, 0, 0, Math.PI * 2); ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = `rgba(255, 80, 40, ${0.10 + 0.12 * blink})`;
    ctx.beginPath(); ctx.ellipse(x, y, R2, R2 * T, 0, 0, Math.PI * 2); ctx.fill();
    // the rock itself, streaking down at the zone (round 20, Remi: "it would
    // be cool if we could see something falling"): position/size lerped from
    // a high offset to the impact point over the telegraph's delay, with a
    // short fiery trail behind it; the impact reads instead of popping.
    const p = Math.min(Math.max(1 - tt / (SPELLS.meteor.delay || 1), 0), 1);
    const fall = 1 - p;                       // 1 = just cast, 0 = impact
    const rx = x + 9 * scale * fall;          // comes in from the upper right
    const ry = y - 26 * scale * fall;
    const rr = (0.55 + 1.05 * p) * scale;     // grows as it nears the ground
    // trail: fading embers strung back along the fall line
    for (let i = 1; i <= 3; i++) {
      const q = Math.min(fall + i * 0.07, 1);
      ctx.fillStyle = `rgba(255, ${150 - i * 30}, 40, ${0.38 - i * 0.1})`;
      ctx.beginPath();
      ctx.arc(x + 9 * scale * q, y - 26 * scale * q, rr * (1 - i * 0.22), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = '#4a2f22';                // the rock: dark core, hot rim
    ctx.beginPath(); ctx.arc(rx, ry, rr, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = `rgba(255, 120, 50, ${0.6 + 0.4 * p})`;
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  // --- Mines (round 21.8, SPELLS.nova): a trap on the ground, deliberately
  // READABLE BUT QUIET (Remi: "a bit of a circle, not a red glowing thing").
  // A thin dashed ring at the TRUE trigger radius, a dark stud in the middle,
  // and one ember pip per stored fireball, so "that one is loaded" is visible
  // from across the arena. Tinted with the planter's colour: whose trap it is
  // is public information, exactly like the ring itself.
  const mines = Array.isArray(vs.mines) ? vs.mines : [];
  for (const m of mines) {
    if (!m || !fin(m.x) || !fin(m.y)) continue;
    const x = view.sx(m.x), y = view.sy(m.y);
    const Rm = (fin(+m.r) ? +m.r : 1.32) * scale;
    const n = Math.max(0, Math.round(+m.n) || 0);
    const owner = (Array.isArray(vs.players) ? vs.players : []).find(q => q && q.id === m.owner);
    const tint = (owner && owner.color) || '#c9782f';
    const pulse = 0.5 + 0.5 * Math.abs(Math.sin(now / (n ? 320 : 700)));
    ctx.save();
    ctx.translate(x, y); ctx.scale(1, T); ctx.translate(-x, -y);   // ground squash
    ctx.globalAlpha = 0.55 + 0.3 * pulse;
    ctx.strokeStyle = tint;
    ctx.lineWidth = 1.5;
    ctx.setLineDash([4, 4]);
    ctx.beginPath(); ctx.arc(x, y, Rm, 0, Math.PI * 2); ctx.stroke();
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
    ctx.fillStyle = '#1a1114';
    ctx.beginPath(); ctx.arc(x, y, Rm * 0.32, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = tint;
    ctx.lineWidth = 1.5;
    ctx.stroke();
    // loaded: one ember pip per stored ball, orbiting the stud
    for (let i = 0; i < n; i++) {
      const ang = -Math.PI / 2 + (i / Math.max(1, n)) * Math.PI * 2 + now / 900;
      const px = x + Math.cos(ang) * Rm * 0.62, py = y + Math.sin(ang) * Rm * 0.62;
      ctx.fillStyle = `rgba(255, 170, 60, ${0.55 + 0.45 * pulse})`;
      ctx.beginPath(); ctx.arc(px, py, Math.max(1.5, Rm * 0.16), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  // --- midas coins (24.9): ground loot everyone can SEE, only the owner can
  // take. YOUR coin is the desirable one: bright gold, glinting, a pulsing
  // pickup ring. Someone else's is a small dull disc (read: "the midas player
  // will walk here", i.e. a free pre-aim spot), never confusable with yours.
  const coins = Array.isArray(vs.coins) ? vs.coins : [];
  for (const c of coins) {
    if (!c || !fin(c.x) || !fin(c.y)) continue;
    const x = view.sx(c.x), y = view.sy(c.y);
    const mine = myId != null && c.owner === myId;
    const r = Math.max(3, 0.42 * scale);
    ctx.save();
    ctx.translate(x, y); ctx.scale(1, T); ctx.translate(-x, -y);   // ground squash
    if (mine) {
      const glint = 0.5 + 0.5 * Math.sin(now / 220);
      ctx.globalAlpha = 0.35 + 0.25 * glint;
      ctx.strokeStyle = '#ffd76a';
      ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(x, y, r * (1.8 + 0.5 * glint), 0, Math.PI * 2); ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.fillStyle = '#ffcf4d';
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = '#8a6a1a'; ctx.lineWidth = 1.2; ctx.stroke();
      ctx.fillStyle = `rgba(255,255,255,${0.35 + 0.45 * glint})`;
      ctx.beginPath(); ctx.arc(x - r * 0.3, y - r * 0.3, r * 0.28, 0, Math.PI * 2); ctx.fill();
    } else {
      ctx.globalAlpha = 0.75;
      ctx.fillStyle = '#8f7f57';
      ctx.beginPath(); ctx.arc(x, y, r * 0.8, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = '#5c5138'; ctx.lineWidth = 1; ctx.stroke();
    }
    ctx.restore();
  }

  // --- lightning telegraphs: the sky-bolt's impact zone, electric and urgent.
  // Same blink language as the meteor's, but in the bolt's per-level tint;
  // the zone appears the INSTANT of the cast; the dodge window IS the spell.
  const bolts = Array.isArray(vs.bolts) ? vs.bolts : [];
  for (const m of bolts) {
    if (!m || !fin(m.x) || !fin(m.y)) continue;
    const tt = fin(+m.t) ? Math.max(0, +m.t) : 0;
    const blink = 0.5 + 0.5 * Math.abs(Math.sin(now / (40 + tt * 160)));
    const x = view.sx(m.x), y = view.sy(m.y);
    const R2 = SPELLS.lightning.radius * scale;
    const tint = BOLT_TINTS[Math.min(Math.max((+m.level || 1) - 1, 0), 2)];
    ctx.strokeStyle = `rgba(${tint}, ${blink})`;
    ctx.lineWidth = 2.5;
    ctx.setLineDash([4, 4]);
    ctx.beginPath(); ctx.ellipse(x, y, R2, R2 * T, 0, 0, Math.PI * 2); ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = `rgba(${tint}, ${0.10 + 0.14 * blink})`;
    ctx.beginPath(); ctx.arc(x, y, R2, 0, Math.PI * 2); ctx.fill();
  }

  // --- mirror walls: shimmering reflective lines ---
  const walls = Array.isArray(vs.walls) ? vs.walls : [];
  for (const wl of walls) {
    if (!wl || !fin(wl.x1) || !fin(wl.y1) || !fin(wl.x2) || !fin(wl.y2)) continue;
    const shimmer = 0.65 + 0.3 * Math.sin(t * 6 + wl.x1);
    ctx.strokeStyle = `rgba(160, 225, 255, ${shimmer})`;
    ctx.lineWidth = 4;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(view.sx(wl.x1), view.sy(wl.y1));
    ctx.lineTo(view.sx(wl.x2), view.sy(wl.y2));
    ctx.stroke();
    ctx.strokeStyle = `rgba(255, 255, 255, ${0.35 * shimmer})`;
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }

  // --- move marker ---
  if (moveMark && fin(moveMark.x) && fin(moveMark.y) && now - moveMark.at < 700) {
    const a = 1 - (now - moveMark.at) / 700;
    ctx.strokeStyle = `rgba(127, 176, 105, ${a})`;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.ellipse(view.sx(moveMark.x), view.sy(moveMark.y),
      6 + 10 * (1 - a), (6 + 10 * (1 - a)) * T, 0, 0, Math.PI * 2);
    ctx.stroke();
  }

  // --- spell range preview (v12, Ju): a dashed reach ring around ME ---
  if (rangePreview && fin(rangePreview.range)) {
    const me = players.find((p) => p && p.id === myId);
    if (me && fin(me.x) && fin(me.y)) {
      ctx.save();
      ctx.strokeStyle = 'rgba(255, 220, 130, 0.75)';
      ctx.lineWidth = 2;
      ctx.setLineDash([8, 6]);
      ctx.beginPath();
      ctx.ellipse(view.sx(me.x), view.sy(me.y),
        rangePreview.range * scale, rangePreview.range * scale * T, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
  }

  // --- projectiles ---
  for (const pr of projectiles) {
    if (!pr || !fin(pr.x) || !fin(pr.y)) continue;
    const x = view.sx(pr.x), y = view.sy(pr.y);
    if (pr.type === 'fireball') {
      // §12: the layered stack; base → element accents → evolution → event.
      // A mosquito owner's ball is a NORMAL fireball; the element's feedback is
      // the PAIR itself: two balls on the same line, a heartbeat apart.
      const el = pr.elements || null;
      const terraMult = el && el.terra
        ? ELEMENTS.terra.fx.projRadiusMult[Math.min(el.terra, 3) - 1] : 1;
      // storm keeps the ball 30% smaller ON TOP of terra (issue #13 v6.1)
      const stormMult = el && el.chainball ? ELEMENTS.chainball.fx.projRadiusMult : 1;
      const r = SPELLS.fireball.radius * terraMult * stormMult * scale;
      const ang = Math.atan2(fin(pr.vy) ? pr.vy : 0, fin(pr.vx) ? pr.vx : 0);
      // base tint: the strongest rider element, unless an event takes it over
      let core = '#ffab40', coreLv = 0;
      if (el) for (const k in el) if (ELEM_CORE[k] && el[k] > coreLv) { coreLv = el[k]; core = ELEM_CORE[k]; }
      // base ball: trail + core glow, both tinted (anger's red core comes from
      // ELEM_CORE; the earned bank never inflates the ball's apparent size)
      const tail = 4;
      const g = ctx.createLinearGradient(x - Math.cos(ang) * r * tail, y - Math.sin(ang) * r * tail, x, y);
      g.addColorStop(0, 'rgba(255, 120, 30, 0)');
      g.addColorStop(1, 'rgba(255, 150, 60, 0.6)');
      ctx.strokeStyle = g; ctx.lineWidth = r * 1.4; ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(x - Math.cos(ang) * r * tail, y - Math.sin(ang) * r * tail);
      ctx.lineTo(x, y); ctx.stroke();
      const glow = ctx.createRadialGradient(x, y, 0, x, y, r * 2.2);
      glow.addColorStop(0, '#fff3c8');
      glow.addColorStop(0.35, core);
      glow.addColorStop(1, 'rgba(255, 90, 20, 0)');
      ctx.fillStyle = glow;
      ctx.beginPath(); ctx.arc(x, y, r * 2.2, 0, TAU); ctx.fill();
      // accents stack: every element the ball carries paints its own tell
      if (el) for (const k in el) {
        const accent = ACCENTS[k];
        if (accent && el[k] > 0) accent(ctx, x, y, r, el[k], ang, t);
      }
    } else if (pr.type === 'genki') {
      // issue #12: the omega ball; radius-TRUE (its hitbox IS the show),
      // tinted by stage, with a slow inner swirl so it reads alive
      const gr = Math.max(3, (fin(+pr.radius) ? +pr.radius : 0.8) * scale);
      const tint = GENKI_TINTS[Math.min(pr.stage || 0, 2)];
      ctx.save();
      const glow = ctx.createRadialGradient(x, y, 0, x, y, gr * 1.6);
      glow.addColorStop(0, '#ffffff');
      glow.addColorStop(0.45, `rgba(${tint}, 0.95)`);
      glow.addColorStop(1, `rgba(${tint}, 0)`);
      ctx.fillStyle = glow;
      ctx.beginPath(); ctx.arc(x, y, gr * 1.6, 0, TAU); ctx.fill();
      ctx.strokeStyle = `rgba(${tint}, 0.9)`;
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(x, y, gr, now / 500, now / 500 + Math.PI * 1.6); ctx.stroke();
      ctx.restore();
    } else if (pr.type === 'swap') {
      // dashed tether from the caster to the swap bolt; the link the trade
      // will travel is VISIBLE (the hook's chain, recolored arcane violet)
      const owner = players.find(p => p && p.id === pr.owner);
      if (owner && fin(owner.x) && fin(owner.y)) {
        ctx.strokeStyle = 'rgba(200, 160, 255, 0.85)';
        ctx.lineWidth = 2;
        ctx.setLineDash([5, 4]);
        ctx.beginPath();
        ctx.moveTo(view.sx(owner.x), view.sy(owner.y));
        ctx.lineTo(x, y);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      const hr = Math.max(9, SPELLS.swap.radius * 2.2 * scale);
      ctx.font = `${Math.round(hr * 2)}px serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('🎭', x, y);
      ctx.textBaseline = 'alphabetic';
    } else if (pr.type === 'ricochet') {
      // Issue #3: a hard little sphere in its owner's colour, so a ball still
      // bouncing around the arena is always attributable. Once its clock is
      // armed (`life` on the wire) the ball dims towards the end and the halo
      // shrinks with the time left — the "when does that stop" feedback.
      // v6.1 (Ju): elements ride the bouncing ball — terra grows it, storm
      // shrinks it, and every accent below composes on it like on a fireball
      const rel = pr.elements || null;
      const r = SPELLS.ricochet.radius * scale
        * (rel && rel.terra ? ELEMENTS.terra.fx.projRadiusMult[Math.min(rel.terra, 3) - 1] : 1)
        * (rel && rel.chainball ? ELEMENTS.chainball.fx.projRadiusMult : 1);
      const owner = players.find(p => p && p.id === pr.owner);
      const tint = (owner && owner.color) || '#cfe8ff';
      // v21.6.3: v14 swapped the spec's life CLOCK for a maxBounces BUDGET and
      // this line kept reading spec.life — undefined.length killed every frame
      // the moment a ricochet flew (Ju's Q crash). Dim by bounces spent now.
      const max2 = SPELLS.ricochet.maxBounces[Math.min(pr.level || 1, 3) - 1];
      const frac = Math.max(0.15, Math.min(1, 1 - (pr.bounces || 0) / Math.max(1, max2)));
      const ang = Math.atan2(fin(pr.vy) ? pr.vy : 0, fin(pr.vx) ? pr.vx : 0);
      ctx.save();
      ctx.globalAlpha = 0.5 + 0.5 * frac;   // full until the first bounce spends budget
      ctx.strokeStyle = tint; ctx.lineWidth = r * 1.1; ctx.lineCap = 'round';
      ctx.globalAlpha *= 0.4;
      ctx.beginPath();
      ctx.moveTo(x - Math.cos(ang) * r * 5, y - Math.sin(ang) * r * 5);
      ctx.lineTo(x, y); ctx.stroke();
      ctx.globalAlpha /= 0.4;
      const glow = ctx.createRadialGradient(x, y, 0, x, y, r * 1.9);
      glow.addColorStop(0, '#ffffff');
      glow.addColorStop(0.45, tint);
      glow.addColorStop(1, 'rgba(255, 255, 255, 0)');
      ctx.fillStyle = glow;
      ctx.beginPath(); ctx.arc(x, y, r * 1.9, 0, TAU); ctx.fill();
      ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(x, y, r * (1 + 0.5 * frac), 0, TAU); ctx.stroke();
      if (rel) for (const k in rel) {
        const accent = ACCENTS[k];
        if (accent && rel[k] > 0) accent(ctx, x, y, r, rel[k], ang, t);
      }
      ctx.restore();
    } else if (pr.type === 'vomit') {
      const r = Math.max(4, SPELLS.vomit.radius * 1.4 * scale);
      ctx.save();
      ctx.fillStyle = '#7a8f2a';
      ctx.strokeStyle = '#b6c95a'; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.fill(); ctx.stroke();
      ctx.restore();
    } else if (pr.type === 'umbra') {
      // issue #9: the Dark Ball — a hole in the light with a violet corona
      const r = SPELLS.umbra.radius * scale;
      ctx.save();
      const halo = ctx.createRadialGradient(x, y, 0, x, y, r * 2.4);
      halo.addColorStop(0, 'rgba(30, 8, 50, 1)');
      halo.addColorStop(0.55, 'rgba(90, 40, 160, 0.8)');
      halo.addColorStop(1, 'rgba(90, 40, 160, 0)');
      ctx.fillStyle = halo;
      ctx.beginPath(); ctx.arc(x, y, r * 2.4, 0, TAU); ctx.fill();
      ctx.fillStyle = '#0b0313';
      ctx.strokeStyle = 'rgba(180, 130, 255, 0.9)'; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.fill(); ctx.stroke();
      ctx.restore();
    } else if (pr.type === 'chainball') {
      // issue #9: the Storm Ball — small, fast, crackling white-gold
      const r = SPELLS.chainball.radius * scale;
      ctx.save();
      const glow = ctx.createRadialGradient(x, y, 0, x, y, r * 2.6);
      glow.addColorStop(0, '#ffffff');
      glow.addColorStop(0.4, 'rgba(255, 235, 140, 0.9)');
      glow.addColorStop(1, 'rgba(255, 220, 90, 0)');
      ctx.fillStyle = glow;
      ctx.beginPath(); ctx.arc(x, y, r * 2.6, 0, TAU); ctx.fill();
      // crackle: two short jitter sparks off the body, seeded by time
      ctx.strokeStyle = 'rgba(255, 245, 200, 0.9)'; ctx.lineWidth = 1.5;
      for (let i = 0; i < 2; i++) {
        const a2 = now / 60 + i * 2.6 + (pr.id % 7);
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + Math.cos(a2) * r * 2.2, y + Math.sin(a2) * r * 2.2);
        ctx.stroke();
      }
      ctx.restore();
    } else if (pr.type === 'boomerang') {
      const r = SPELLS.boomerang.radius * 0.9 * scale; // drawn a hair inside the hitbox
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(t * 14);
      ctx.strokeStyle = '#cfe8ff'; ctx.lineWidth = 3; ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(-r, 0); ctx.lineTo(r, 0);
      ctx.moveTo(0, -r); ctx.lineTo(0, r);
      ctx.stroke();
      ctx.restore();
    }
  }

  // --- players ---
  for (const pl of players) {
    if (!pl || !pl.alive || !fin(pl.x) || !fin(pl.y)) continue;
    const x = view.sx(pl.x), y = view.sy(pl.y);
    // radius comes from the server (grows with kill lead, shrinks when trailing);
    // drawn slightly larger than the hitbox for readability
    const r = (fin(pl.radius) ? pl.radius : PLAYER.RADIUS) * scale * 1.2;

    // Vanish (SPELLS.vanish): this can only ever be YOUR OWN body; an invisible
    // player has no x/y in anybody else's snapshot, so no other client reaches
    // this line for them. You still need to see yourself to play, so the body
    // goes ghostly and wears a dashed ring plus a countdown; both flash once it
    // is nearly over, which is the "when is it ending" half of the feedback.
    const hidden = fin(pl.vanishT) && pl.vanishT > 0;
    // Statue (SPELLS.statue, round 21.4): for these 2 s the player IS a golden
    // pillar; same column shape as the obsidian ones above, gold palette and a
    // shine, so "that one cannot be hurt and blocks balls" reads at a glance.
    // Name and HP bar stay above it: the pillar is still a player.
    const statue = fin(pl.statueT) && pl.statueT > 0;
    ctx.save();
    if (hidden) {
      const ending = pl.vanishT < 0.5;
      const blink = ending ? 0.35 + 0.35 * (Math.sin(now / 60) > 0 ? 1 : 0) : 0.4;
      ctx.globalAlpha *= blink;   // keep the round-end world fade (line 98)
      ctx.setLineDash([5, 5]);
      ctx.strokeStyle = ending ? 'rgba(255, 210, 120, 0.95)' : 'rgba(210, 200, 255, 0.9)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(x, y, r * 1.55, now / 900, now / 900 + Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.textAlign = 'center';
      ctx.font = '700 11px ui-monospace, Menlo, monospace';
      ctx.fillStyle = ending ? 'rgba(255, 210, 120, 1)' : 'rgba(220, 210, 255, 1)';
      ctx.fillText(`👁️ ${(+pl.vanishT).toFixed(1)}s`, x, y - r - 26);
    }

    // Genki charge (issue #12): the ball grows ABOVE the head, public, tinted
    // by stage, its current damage printed on it; the whole arena reads it
    if (fin(+pl.genkiR) && +pl.genkiR > 0) {
      const gr = Math.max(3, +pl.genkiR * scale);
      const gy = y - r - gr - 10;
      const tint = GENKI_TINTS[Math.min(+pl.genkiStage || 0, 2)];
      ctx.save();
      const glow = ctx.createRadialGradient(x, gy, 0, x, gy, gr * 1.5);
      glow.addColorStop(0, '#ffffff');
      glow.addColorStop(0.5, `rgba(${tint}, 0.9)`);
      glow.addColorStop(1, `rgba(${tint}, 0)`);
      ctx.fillStyle = glow;
      ctx.beginPath(); ctx.arc(x, gy, gr * 1.5, 0, TAU); ctx.fill();
      ctx.strokeStyle = `rgba(${tint}, 0.9)`; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(x, gy, gr, now / 600, now / 600 + Math.PI * 1.7); ctx.stroke();
      if (fin(+pl.genkiDmg)) {
        ctx.textAlign = 'center';
        ctx.font = '700 12px ui-monospace, Menlo, monospace';
        ctx.fillStyle = '#ffffff';
        ctx.fillText(String(Math.round(+pl.genkiDmg)), x, gy + 4);
      }
      ctx.restore();
    }

    // Coal Brazier aura (ITEMS.brazier, round 21.5): a radius-TRUE ring at the
    // exact distance that burns, read straight off the owner's item level, so
    // the client needs no extra wire field. Deliberately faint (a warm fill +
    // a slow breath on the edge): it is on screen for the whole round, so it
    // must never clutter the fight. Drawn UNDER the body, and skipped while
    // vanished; for other clients there is no position to draw at anyway
    // (snapshot strips it), this is the "not even on your own screen" half of
    // Remi's ruling that passive damage must not give stealth away.
    const brazLv = pl.items && pl.items.brazier;
    if (brazLv > 0 && !hidden) {
      const br = itemFxAt('brazier', 'auraR', brazLv) * scale;
      const breath = 0.85 + 0.15 * Math.sin(now / 600);
      ctx.fillStyle = 'rgba(255, 130, 40, 0.055)';
      ctx.beginPath(); ctx.ellipse(x, y, br, br * T, 0, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = `rgba(255, 160, 60, ${0.30 * breath})`;
      ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.ellipse(x, y, br, br * T, 0, 0, Math.PI * 2); ctx.stroke();
    }
    // Vampire feast ring (round 24): radius-TRUE like the Hat's, PUBLIC by
    // design (Remi: "people see your range too"), and deliberately NOT the
    // Hat's look, so owning both never confuses: dotted, dark blood red, no
    // warm fill, and it breathes on its own slower clock. Skipped while
    // vanished for the same stealth ruling as the Hat's ring.
    const vampRingLv = pl.elements && pl.elements.vampire;
    if (vampRingLv > 0 && !hidden) {
      const vr = ELEMENTS.vampire.fx.feastR * scale;
      const vb = 0.75 + 0.25 * Math.sin(now / 900);
      ctx.save();
      ctx.setLineDash([5, 6]);
      ctx.strokeStyle = `rgba(200, 40, 70, ${0.38 * vb})`;
      ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.ellipse(x, y, vr, vr * T, 0, 0, Math.PI * 2); ctx.stroke();
      ctx.restore();
    }

    // lava tint / shadow
    ctx.fillStyle = 'rgba(0,0,0,0.35)';
    ctx.beginPath(); ctx.ellipse(x, y + r * 0.6, r * 1.05, r * 0.45, 0, 0, Math.PI * 2); ctx.fill();

    // body, or, mid-Statue, a gold column in its place
    if (statue) {
      const sr = r * 1.15;
      // warm halo: gold catching the lava light, and the one cue that this
      // column is a player and not scenery
      const halo = ctx.createRadialGradient(x, y, sr * 0.6, x, y, sr * 1.8);
      halo.addColorStop(0, 'rgba(255, 205, 80, 0.30)');
      halo.addColorStop(1, 'rgba(255, 180, 40, 0)');
      ctx.fillStyle = halo;
      ctx.beginPath(); ctx.arc(x, y, sr * 1.8, 0, Math.PI * 2); ctx.fill();
      // the column itself (the obsidian pillar's gradient, gold)
      const g = ctx.createRadialGradient(x - sr * 0.35, y - sr * 0.4, sr * 0.15, x, y, sr);
      g.addColorStop(0, '#fff0b8');
      g.addColorStop(0.5, '#e0a92c');
      g.addColorStop(1, '#7a4e0c');
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(x, y, sr, 0, Math.PI * 2); ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = 'rgba(60, 35, 0, 0.75)';
      ctx.stroke();
      // shine: a bright sweep on the upper-left, plus a small glint
      ctx.strokeStyle = 'rgba(255, 248, 210, 0.85)';
      ctx.lineWidth = Math.max(2, sr * 0.16);
      ctx.beginPath(); ctx.arc(x, y, sr * 0.78, Math.PI * 1.05, Math.PI * 1.55); ctx.stroke();
      ctx.fillStyle = 'rgba(255, 255, 235, 0.9)';
      ctx.beginPath(); ctx.arc(x - sr * 0.34, y - sr * 0.42, sr * 0.14, 0, Math.PI * 2); ctx.fill();
    } else if (knightReady) {
      // v9 (Sam): the warlock IS an animated character now. Its identity stays
      // readable as a coloured disc on the ground UNDER the feet (the old body
      // disc is not drawn over the sprite), and the collision circle is
      // untouched: this is paint, not physics.
      ctx.save();
      ctx.globalAlpha = 0.55;
      ctx.fillStyle = pl.color;
      ctx.beginPath(); ctx.ellipse(x, y + r * 0.12, r * 0.92, r * 0.42, 0, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = pl.id === myId ? 'rgba(255,255,255,.8)' : 'rgba(0,0,0,0.45)';
      ctx.beginPath(); ctx.ellipse(x, y + r * 0.12, r * 0.92, r * 0.42, 0, 0, Math.PI * 2); ctx.stroke();
    } else if (wizardBodies) {
      // v15 (Ju): a WC3-style ground disc keeps the colour identity readable
      // (squashed under the camera), the sorcerer stands on it.
      ctx.save();
      ctx.globalAlpha *= 0.6;
      ctx.fillStyle = pl.color;
      ctx.beginPath(); ctx.ellipse(x, y + r * 0.15, r * 1.05, r * 1.05 * T * 0.6, 0, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = 'rgba(0,0,0,0.5)';
      ctx.beginPath(); ctx.ellipse(x, y + r * 0.15, r * 1.05, r * 1.05 * T * 0.6, 0, 0, Math.PI * 2); ctx.stroke();
    } else {
      ctx.fillStyle = pl.color;
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = pl.id === myId ? '#fff' : 'rgba(0,0,0,0.45)';
      ctx.stroke();
    }
    // liseré rouge: a constant red ring so you can ALWAYS spot yourself
    // (v15: at the FEET, squashed with the ground)
    if (pl.id === myId) {
      ctx.strokeStyle = 'rgba(255, 59, 48, 0.9)';
      ctx.lineWidth = 2.5;
      ctx.beginPath(); ctx.ellipse(x, y + r * 0.15, r * 1.3, r * 1.3 * T * 0.6, 0, 0, Math.PI * 2); ctx.stroke();
    } else if (myTeam != null && pl.team === myTeam) {
      // …and an ALLY wears the same ring in the team's colour (round 21.3).
      // Your spells pass straight through them, so "don't shoot that one" has
      // to be readable in the arena, not only on the scoreboard. Never drawn in
      // a solo lobby: your own number is unique, so nothing else matches it.
      ctx.strokeStyle = teamTint(myTeam);
      ctx.lineWidth = 2.5;
      ctx.beginPath(); ctx.ellipse(x, y + r * 0.15, r * 1.3, r * 1.3 * T * 0.6, 0, 0, Math.PI * 2); ctx.stroke();
    }
    // hood highlight + avatar emoji; a statue has neither: it is stone now,
    // and the status rings below are all things it is immune to anyway
    if (!statue && knightReady) {
      drawKnight(ctx, pl, x, y, r, kdt, {
        cast: casters.has(pl.id), hurt: hurtNow.has(pl.id), dead: !pl.alive,
      });
    } else if (!statue && wizardBodies) {
      drawWizard(ctx, pl, x, y, r, T, kdt, { cast: casters.has(pl.id), now });
    } else if (!statue) {
      ctx.fillStyle = 'rgba(255,255,255,0.22)';
      ctx.beginPath(); ctx.arc(x - r * 0.25, y - r * 0.3, r * 0.45, 0, Math.PI * 2); ctx.fill();

      const face = avatarImage(pl.avatar);
      if (face) {
        const d = r * 1.9;
        ctx.save();
        ctx.beginPath(); ctx.arc(x, y, r * 0.95, 0, Math.PI * 2); ctx.clip();
        ctx.drawImage(face, x - d / 2, y - d / 2, d, d);
        ctx.restore();
      } else if (BLANK_FACE.complete && BLANK_FACE.naturalWidth) {
        // v8.2 (Sam): an unresolved face falls back to the blank portrait at the
        // SAME size. Never draw the avatar id as text in the arena.
        const d = r * 1.9;
        ctx.save();
        ctx.beginPath(); ctx.arc(x, y, r * 0.95, 0, Math.PI * 2); ctx.clip();
        ctx.drawImage(BLANK_FACE, x - d / 2, y - d / 2, d, d);
        ctx.restore();
      } else if (typeof pl.avatar === 'string' && pl.avatar.length <= 3) {
        // a co-op campaign unit still wears an emoji: that is a glyph, not an id
        ctx.font = `${Math.round(r * 1.6)}px serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = '#fff';
        // the Golden Pillar avatar: the moai through NOPE's gold filter. On an
        // engine without ctx.filter the set is a silent no-op and the plain
        // moai draws, which is an acceptable body, not a blank.
        if (pl.avatar === AVATAR_GOLD) {
          ctx.save();
          ctx.filter = 'sepia(1) saturate(5.5) hue-rotate(-12deg) brightness(1.12)';
          ctx.fillText('🗿', x, y);
          ctx.restore();
        } else {
          ctx.fillText(pl.avatar, x, y);
        }
        ctx.textBaseline = 'alphabetic';
      }
    }

    if (pl.inLava && !statue) {
      const fl = 0.5 + 0.5 * Math.sin(t * 20 + x);
      ctx.strokeStyle = `rgba(255, 100, 20, ${0.5 + 0.4 * fl})`;
      ctx.lineWidth = 3;
      ctx.beginPath(); ctx.arc(x, y, r * 1.25, 0, Math.PI * 2); ctx.stroke();
    }
    // Fire Walk (SPELLS.firewalk, round 22): the immunity is running; a warm
    // double flame-gold ring on EVERYONE's screen (`fw` is public wire, seconds
    // left, present only while active), so "the lava is free for them right
    // now" reads at a glance and chasing them into it is an informed mistake.
    if (fin(pl.fw) && pl.fw > 0 && !statue) {
      const fl = 0.5 + 0.5 * Math.sin(t * 12 + x);
      ctx.strokeStyle = `rgba(255, 190, 60, ${0.55 + 0.35 * fl})`;
      ctx.lineWidth = 3;
      ctx.beginPath(); ctx.arc(x, y, r * 1.45, 0, Math.PI * 2); ctx.stroke();
      ctx.strokeStyle = `rgba(255, 120, 30, ${0.30 + 0.25 * fl})`;
      ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(x, y, r * 1.62, 0, Math.PI * 2); ctx.stroke();
    }
    // Hat of Aura burn (round 21.8): the victim smoulders; a thin ember ring
    // that survives leaving the owner's circle, which is the whole point of the
    // linger. Never drawn on the owner: `burning` only ever marks a victim.
    if (pl.burning && !statue) {
      const fl = 0.5 + 0.5 * Math.sin(t * 9 + x);
      ctx.strokeStyle = `rgba(255, 140, 40, ${0.35 + 0.35 * fl})`;
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(x, y, r * 1.18, 0, Math.PI * 2); ctx.stroke();
    }
    if (pl.slow && !statue) {
      // frost chill: icy blue ring (elemental mode)
      ctx.strokeStyle = 'rgba(140, 200, 255, 0.85)';
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(x, y, r * 1.35, 0, Math.PI * 2); ctx.stroke();
    }
    if (pl.stun && !statue) {
      // frozen solid: a thick ice shell, unmistakable; you cannot act
      ctx.strokeStyle = 'rgba(200, 240, 255, 0.95)';
      ctx.fillStyle = 'rgba(150, 215, 255, 0.22)';
      ctx.lineWidth = 3;
      ctx.beginPath(); ctx.arc(x, y, r * 1.45, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    }
    // Malady contagion aura (elemental): the plague's catch radius drawn on
    // the PATIENT: step inside this circle and it is yours. maladyR arrives
    // in world units from the snapshot (the instance's level sizes it).
    if (fin(pl.maladyR) && pl.maladyR > 0) {
      const ar = pl.maladyR * scale;
      const pulse = 0.75 + 0.25 * Math.sin(now / 250);
      ctx.fillStyle = 'rgba(110, 200, 90, 0.10)';
      ctx.beginPath(); ctx.arc(x, y, ar, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = `rgba(130, 220, 110, ${0.4 * pulse})`;
      ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(x, y, ar, 0, Math.PI * 2); ctx.stroke();
    }
    // Stack pips. Stacks are PRIVATE (round 12), so the snapshot only ever
    // carries YOUR count on an enemy (`myStacks`) and the worst incoming pile on
    // your own body (`stacksOnMe`); exactly one of the two is ever present,
    // which is why one expression covers both. Frost pips arc over the head,
    // gale's dashes under it, midas right, malady left, anger upper-right.
    const mine = pl.myStacks || pl.stacksOnMe || null;
    if (mine && mine.frost > 0) {
      const of = ELEMENTS.frost.fx.stacksToTrigger;
      for (let i = 0; i < Math.min(mine.frost, of); i++) {
        const ang = -Math.PI / 2 + (i - (of - 1) / 2) * 0.42;
        ctx.fillStyle = 'rgba(168, 216, 255, 0.95)';
        ctx.beginPath();
        ctx.arc(x + Math.cos(ang) * r * 1.6, y + Math.sin(ang) * r * 1.6, 2.6, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    // Gale pips: the same "N of 3 and then it pops" reading as frost, drawn as
    // short radial DASHES so a body carrying both is still legible (frost+gale
    // is a legal build; every element stacks with every other).
    //
    // ⚠ They arc BELOW the body, not above with frost's. The band from
    // ~1.65r to ~2.15r above the centre is where the HP bar is (`y - r - 12`,
    // 5 px tall (an ABSOLUTE offset, so it covers that band at every zoom), and
    // the first version of these pips was drawn at 1.9-2.2r and was completely
    // hidden behind it. That is the mosquito scar exactly: computed, on the
    // wire, never visible. Verified by screenshot, not by reading the code.
    if (mine && mine.gale > 0) {
      const ofG = ELEMENTS.gale.fx.stacksToTrigger;
      ctx.strokeStyle = 'rgba(230, 242, 255, 0.95)';
      ctx.lineWidth = 2;
      for (let i = 0; i < Math.min(mine.gale, ofG); i++) {
        const ang = Math.PI / 2 + (i - (ofG - 1) / 2) * 0.5;
        const r0 = r * 1.45, r1 = r * 1.85;
        ctx.beginPath();
        ctx.moveTo(x + Math.cos(ang) * r0, y + Math.sin(ang) * r0);
        ctx.lineTo(x + Math.cos(ang) * r1, y + Math.sin(ang) * r1);
        ctx.stroke();
      }
    }
    // Midas mark (24.1): the gold HUNT orb, anger's look in gold ("a big
    // yellow mark like the big red mark", Remi). Right side: frost owns the
    // top arc, gale the bottom dashes, anger the upper-right diagonal.
    if (mine && mine.midas > 0) {
      const px2 = x + r * 1.75, py2 = y;
      ctx.fillStyle = 'rgba(255, 200, 40, 0.95)';
      ctx.strokeStyle = 'rgba(120, 85, 0, 0.9)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(px2, py2, 3.4, 0, Math.PI * 2);
      ctx.fill(); ctx.stroke();
      // the glint that makes it an orb, not a dot (anger's tell)
      ctx.fillStyle = 'rgba(255, 245, 200, 0.9)';
      ctx.beginPath();
      ctx.arc(px2 - 1, py2 - 1, 1.1, 0, Math.PI * 2);
      ctx.fill();
    }
    // Malady mark (round 19): your first hit planted the 🦠; your next one
    // infects. One sickly-green pip on the LEFT: midas owns the right, frost
    // the top arc, gale the bottom dashes.
    if (mine && mine.malady > 0) {
      ctx.fillStyle = 'rgba(140, 220, 110, 0.95)';
      ctx.strokeStyle = 'rgba(40, 90, 30, 0.9)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(x - r * 1.75, y, 3.2, 0, Math.PI * 2);
      ctx.fill(); ctx.stroke();
    }
    // Anger mark: the hunt is on; this body wears the red orb. Upper-right
    // diagonal (a free slot: frost owns the top arc, gale the bottom dashes,
    // midas the right, malady the left). Shown to the owner (myStacks) and the
    // marked victim (stacksOnMe) alike.
    if (mine && mine.anger > 0) {
      const px = x + r * 1.24, py = y - r * 1.24;
      ctx.fillStyle = 'rgba(255, 70, 55, 0.95)';
      ctx.strokeStyle = 'rgba(110, 10, 10, 0.9)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(px, py, 3.4, 0, Math.PI * 2);
      ctx.fill(); ctx.stroke();
      // a tiny glint so it reads as an orb, not a dot
      ctx.fillStyle = 'rgba(255, 220, 210, 0.9)';
      ctx.beginPath();
      ctx.arc(px - 1, py - 1, 1.1, 0, Math.PI * 2);
      ctx.fill();
    }
    // Vampire blood marks (round 24): this body owes you a feast. Upper-LEFT
    // diagonal (the last free slot around a body: frost top, gale bottom,
    // midas right, malady left, anger upper-right). The pile is unbounded, so
    // past 1 the count is a NUMBER next to the drop, not more dots.
    if (mine && mine.vampire > 0) {
      const px = x - r * 1.24, py = y - r * 1.24;
      ctx.fillStyle = 'rgba(200, 40, 70, 0.95)';
      ctx.strokeStyle = 'rgba(90, 5, 20, 0.9)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(px, py, 3.2, 0, Math.PI * 2);
      ctx.fill(); ctx.stroke();
      if (mine.vampire > 1) {
        ctx.save();
        ctx.font = 'bold 10px system-ui, sans-serif';
        ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
        ctx.fillStyle = 'rgba(255, 200, 210, 0.95)';
        ctx.fillText(String(mine.vampire), px + 5, py);
        ctx.restore();
      }
    }
    if (pl.charging) {
      // repulse wind-up: hard-blinking double ring; VERY visible on purpose
      const on = Math.sin(now / 70) > 0;
      ctx.strokeStyle = on ? 'rgba(255, 230, 120, 0.95)' : 'rgba(255, 120, 40, 0.55)';
      ctx.lineWidth = 3;
      ctx.beginPath(); ctx.arc(x, y, r * 1.5, 0, Math.PI * 2); ctx.stroke();
      ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(x, y, r * 1.9, 0, Math.PI * 2); ctx.stroke();
    }
    if (fin(pl.shieldT) && pl.shieldT > 0) {
      ctx.strokeStyle = 'rgba(140, 210, 255, 0.9)';
      ctx.fillStyle = 'rgba(140, 210, 255, 0.14)';
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(x, y, r * 1.7, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    }
    // Blood Debt (issue #1): the gray absorb ring while the window is open
    if (fin(pl.debtT) && pl.debtT > 0) {
      ctx.strokeStyle = 'rgba(190, 190, 200, 0.95)';
      ctx.fillStyle = 'rgba(150, 150, 165, 0.18)';
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(x, y, r * 1.8, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    }

    // name + hp (v15: the sorcerer is ~3 bodies tall, so the plate rides
    // above the hat instead of clipping through it)
    const bw = 46;
    const topY = (!statue && wizardBodies) ? y - r * 2.6 : y - r;
    ctx.font = '11px ui-sans-serif, system-ui';
    ctx.textAlign = 'center';
    ctx.fillStyle = pl.id === myId ? '#ffffff' : '#d8cbb2';
    ctx.fillText(String(pl.name ?? ''), x, topY - 16);
    ctx.fillStyle = 'rgba(0,0,0,0.6)';
    ctx.fillRect(x - bw / 2, topY - 12, bw, 5);
    const rawFrac = (+pl.hp || 0) / (+pl.maxHp || PLAYER.MAX_HP);
    const frac = fin(rawFrac) ? Math.max(0, Math.min(1, rawFrac)) : 0;
    ctx.fillStyle = frac > 0.5 ? '#7fb069' : frac > 0.25 ? '#f0b64a' : '#c0392b';
    ctx.fillRect(x - bw / 2, topY - 12, bw * frac, 5);
    // Blood Debt (issue #1): the stored gray health eats the TOP of the bar,
    // the slice you will lose if the debt comes due. Capped at current hp.
    const debtFrac = Math.min(Math.max(0, +pl.debtDamage || 0), Math.max(0, +pl.hp || 0)) /
      (+pl.maxHp || PLAYER.MAX_HP);
    if (debtFrac > 0) {
      ctx.fillStyle = '#9a9aa5';
      ctx.fillRect(x - bw / 2 + bw * Math.max(0, frac - debtFrac),
        topY - 12, bw * Math.min(frac, debtFrac), 5);
    }
    // Rush whiff shield (v13, Ju): PUBLIC. The protected slice grays the TOP
    // of the green bar (same grammar as Blood Debt's stored gray), and a pale
    // ring hugs the body while the 3 s hold.
    const shieldFrac = Math.min(Math.max(0, +pl.shield || 0), Math.max(0, +pl.hp || 0)) /
      (+pl.maxHp || PLAYER.MAX_HP);
    if (shieldFrac > 0) {
      ctx.fillStyle = '#c8cdd4';
      ctx.fillRect(x - bw / 2 + bw * Math.max(0, frac - shieldFrac),
        topY - 12, bw * Math.min(frac, shieldFrac), 5);
      ctx.strokeStyle = 'rgba(200, 210, 225, 0.85)';
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(x, y, r * 1.35, 0, Math.PI * 2); ctx.stroke();
    }
    ctx.restore();   // pairs with the Vanish ghosting save() above
  }

  // --- Trash Talk bubbles (issue #4) ---
  // A separate pass on top of every body, so a line is never half-covered by
  // the player standing in front. Anchored to the live position, and skipped
  // entirely for anyone the snapshot gives no place to draw (an invisible
  // player has no x/y here, so a bubble can never give one away).
  for (const b of bubbles) {
    const pl = players.find(p => p && p.id === b.id);
    if (!pl || !pl.alive || !fin(pl.x) || !fin(pl.y)) continue;
    const age = (now - b.at) / (b.until - b.at);
    if (!(age >= 0 && age <= 1)) continue;
    const alpha = (age > 0.75 ? (1 - age) / 0.25 : 1) * worldAlpha;
    if (alpha <= 0.01) continue;
    const r = (fin(pl.radius) ? pl.radius : PLAYER.RADIUS) * scale * 1.2;
    const x = view.sx(pl.x);
    const y = view.sy(pl.y) - r - 30 - age * 8;   // drifts up as it fades
    // Remi (issue #4, second pass): "too visible and takes too much space";
    // a bit smaller and just white letters with no background". Round 23: one
    // uniform plain style; the upper/lower case alone carries the intensity.
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.font = '10px ui-sans-serif, system-ui';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#ffffff';
    ctx.fillText(b.text, x, y);
    ctx.restore();
  }

  // --- fx ---
  drawFx(view, fx, now, worldAlpha, vs);

  ctx.globalAlpha = 1;
  // Dark Ball blackout (issue #9): YOUR screen goes dark — the whole world,
  // fx included, disappears behind the veil; only the countdown remains (the
  // DOM HUD stays, per Ju's "il ne voit plus la map"). blindT rides only the
  // viewer's own snapshot entry, so this can never darken a spectator.
  const meBlind = vs.me && fin(+vs.me.blindT) ? +vs.me.blindT : 0;
  if (meBlind > 0) {
    ctx.save();
    // a soft edge on the way out: the last 0.4 s fade the veil off
    ctx.globalAlpha = Math.min(1, meBlind / 0.4) * 0.97;
    ctx.fillStyle = '#020104';
    ctx.fillRect(0, 0, view.w, view.h);
    ctx.globalAlpha = 1;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.font = '48px sans-serif';
    ctx.fillText('🌑', view.w / 2, view.h / 2 - 20);
    ctx.font = '700 20px ui-monospace, Menlo, monospace';
    ctx.fillStyle = 'rgba(200, 160, 255, 0.9)';
    ctx.fillText(`${meBlind.toFixed(1)} s`, view.w / 2, view.h / 2 + 24);
    ctx.restore();
  }
  drawBanners(view, vs, players, myId);
}

// The low-res layer: only the drifting lava-blob gradients (by far the most
// expensive paints), at ~1/3 resolution. Base color and level art are drawn
// full-res on the main canvas by draw().
// ---- the magma texture (v21.2, Ju: "s'il sait faire, tu sais faire") ------
// Generated ONCE at load: a jittered-grid Voronoi crack network computed per
// pixel (detail no per-frame draw could afford), split into two layers: the
// dark ROCK plates, and the incandescent VEINS alone (drawn additively each
// frame with traveling heat waves, so the still image LIVES).
let MAGMA = null;
function makeMagma() {
  const S = 768, CELL = 56;
  const rock = document.createElement('canvas'); rock.width = rock.height = S;
  const veins = document.createElement('canvas'); veins.width = veins.height = S;
  const rctx = rock.getContext('2d'), vctx = veins.getContext('2d');
  const G = Math.ceil(S / CELL) + 2;
  const seeds = [];
  const hash = (i, j, k) => {
    const x = Math.sin(i * 127.1 + j * 311.7 + k * 74.7) * 43758.5453;
    return x - Math.floor(x);
  };
  for (let j = -1; j < G; j++) for (let i = -1; i < G; i++)
    seeds.push({ i, j, x: (i + 0.15 + 0.7 * hash(i, j, 1)) * CELL,
                 y: (j + 0.15 + 0.7 * hash(i, j, 2)) * CELL,
                 tint: hash(i, j, 3) });
  const grid = new Map();
  for (const s2 of seeds) grid.set(s2.i + ',' + s2.j, s2);
  const rimg = rctx.createImageData(S, S), vimg = vctx.createImageData(S, S);
  const rd = rimg.data, vd = vimg.data;
  for (let y = 0; y < S; y++) {
    const gj = Math.floor(y / CELL);
    for (let x = 0; x < S; x++) {
      const gi = Math.floor(x / CELL);
      let f1 = 1e9, f2 = 1e9, tint = 0;
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
        const s2 = grid.get((gi + di) + ',' + (gj + dj));
        if (!s2) continue;
        const d = Math.hypot(s2.x - x, s2.y - y);
        if (d < f1) { f2 = f1; f1 = d; tint = s2.tint; }
        else if (d < f2) f2 = d;
      }
      const edge = f2 - f1;                     // 0 at a crack, grows inward
      const p = (y * S + x) * 4;
      // rock: near-black plates, per-cell tint + fine hash grain
      const grain = hash(x, y, 7) * 10;
      const heat = Math.max(0, 1 - edge / 7);   // plates glow faintly near cracks
      rd[p] = 22 + tint * 14 + grain + heat * 30;
      rd[p + 1] = 9 + tint * 6 + grain * 0.5 + heat * 10;
      rd[p + 2] = 5 + grain * 0.3;
      rd[p + 3] = 255;
      // veins: alpha only where the crack is, white-hot core to orange edge
      const v2 = Math.max(0, 1 - edge / 4.5);   // 1 in the crack center
      const vs = v2 * v2;
      vd[p] = 255;
      vd[p + 1] = 150 + 90 * vs;
      vd[p + 2] = 30 + 120 * vs * vs;
      vd[p + 3] = Math.round(255 * Math.min(1, vs * 1.4));
    }
  }
  rctx.putImageData(rimg, 0, 0);
  vctx.putImageData(vimg, 0, 0);
  MAGMA = { rock, veins, S };
}

function drawBackdrop(view, worldAlpha, t) {
  const ctx = view.bctx;
  const w = view.back.width, h = view.back.height;
  if (worldAlpha <= 0.01) { ctx.clearRect(0, 0, w, h); return; }
  const cx = w / 2, cy = h / 2;
  const maxR = Math.hypot(w, h) / 2;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  if (LAVA_SEA.complete && LAVA_SEA.naturalWidth) {
    // v21.3: JU'S image is the ground truth. A slow breathing pan keeps the
    // still alive even before the effects land on top.
    const iw = LAVA_SEA.naturalWidth, ih = LAVA_SEA.naturalHeight;
    const s2 = Math.max(w / iw, h / ih) * (1.03 + 0.012 * Math.sin(t * 0.11));
    const dx = (w - iw * s2) / 2 + Math.sin(t * 0.07) * 6;
    const dy = (h - ih * s2) / 2 + Math.cos(t * 0.09) * 5;
    ctx.drawImage(LAVA_SEA, dx, dy, iw * s2, ih * s2);
  } else {
    if (!MAGMA) makeMagma();
    const scale2 = Math.max(w, h) / MAGMA.S * 1.25;
    ctx.setTransform(scale2, 0, 0, scale2, -(MAGMA.S * scale2 - w) / 2, -(MAGMA.S * scale2 - h) / 2);
    ctx.drawImage(MAGMA.rock, 0, 0);
    ctx.drawImage(MAGMA.veins, 0, 0);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }
  // heat waves: drifting hot spots brightening the lava they pass over
  ctx.globalCompositeOperation = 'lighter';
  for (let k = 0; k < 3; k++) {
    const ang = t * (0.10 + k * 0.05) + k * 2.1;
    const hx = cx + Math.cos(ang) * maxR * 0.55;
    const hy = cy + Math.sin(ang) * maxR * 0.45;
    const hr = maxR * 0.30;
    const g = ctx.createRadialGradient(hx, hy, 0, hx, hy, hr);
    const a2 = 0.10 + 0.06 * Math.sin(t * 1.5 + k * 2);
    g.addColorStop(0, `rgba(255, 170, 60, ${a2})`);
    g.addColorStop(1, 'rgba(255, 140, 40, 0)');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(hx, hy, hr, 0, Math.PI * 2); ctx.fill();
  }
  ctx.globalCompositeOperation = 'source-over';
  // rising embers, stateless from (index, t)
  for (let i = 0; i < 14; i++) {
    const h1 = Math.sin(i * 127.3) * 0.5 + 0.5;
    const h2 = Math.sin(i * 61.7) * 0.5 + 0.5;
    const period = 3 + h2 * 3;
    const ph = ((t + h1 * 41) % period) / period;
    const ex2 = (h1 * 1.3 % 1) * w + Math.sin(ph * 8 + i) * 8;
    const ey2 = h * (0.15 + 0.8 * h2) - ph * 34;
    ctx.fillStyle = `rgba(255, ${180 + 50 * h2 | 0}, 70, ${0.5 * (1 - ph)})`;
    ctx.beginPath(); ctx.arc(ex2, ey2, 1 + h1, 0, Math.PI * 2); ctx.fill();
  }
  // the breathing halo at the slab, and darkened far corners
  const halo = ctx.createRadialGradient(cx, cy, maxR * 0.18, cx, cy, maxR * (0.60 + 0.03 * Math.sin(t * 0.7)));
  halo.addColorStop(0, 'rgba(255, 150, 40, 0.22)');
  halo.addColorStop(1, 'rgba(255, 90, 20, 0)');
  ctx.fillStyle = halo;
  ctx.fillRect(0, 0, w, h);
  const dark = ctx.createRadialGradient(cx, cy, maxR * 0.6, cx, cy, maxR * 1.05);
  dark.addColorStop(0, 'rgba(10, 3, 1, 0)');
  dark.addColorStop(1, 'rgba(10, 3, 1, 0.4)');
  ctx.fillStyle = dark;
  ctx.fillRect(0, 0, w, h);
}

// Banner-only path used when the round-end reveal has fully hidden the world.
function drawWorldDone(view, vs, fx, myId, now) {
  if (!vs) return;
  view.ctx.globalAlpha = 1;
  drawBanners(view, vs, Array.isArray(vs.players) ? vs.players : [], myId);
}

function drawBanners(view, vs, players, myId) {
  const { ctx } = view;
  ctx.textAlign = 'center';
  if (vs.phase === 'countdown') {
    const n = Math.ceil(fin(vs.phaseT) ? vs.phaseT : 0);
    ctx.font = 'small-caps 500 26px Georgia, serif';
    ctx.fillStyle = '#e8d9b0';
    ctx.fillText(`Round ${vs.round}`, view.cx, view.cy - 60);
    ctx.font = '700 92px Georgia, serif';
    ctx.fillStyle = '#ff5d1f';
    ctx.shadowColor = '#ff5d1f'; ctx.shadowBlur = 30;
    ctx.fillText(String(n), view.cx, view.cy + 20);
    ctx.shadowBlur = 0;
    // the level's title, small under the count; quotes included
    const lv = currentLevel();
    if (lv && lv.title) {
      ctx.font = 'italic 16px Georgia, serif';
      ctx.fillStyle = '#9a8d80';
      ctx.fillText(`“${lv.title}”`, view.cx, view.cy + 64);
    }
  }
  if (vs.phase === 'roundEnd' && vs.roundSummary && typeof vs.roundSummary === 'object') {
    drawRoundEndBanner(view, vs, players, myId);
  }
  if (vs.phase === 'battle' && vs.me && !vs.me.alive) {
    ctx.font = 'small-caps 500 22px Georgia, serif';
    ctx.fillStyle = 'rgba(232, 217, 176, 0.85)';
    // A player who has never died is a mid-game joiner waiting to be seated.
    const text = vs.me.spectator ? 'Spectating'
      : vs.me.deaths > 0 ? 'You are ash (spectating)' : 'You join next round';
    ctx.fillText(text, view.cx, 64);
  }
}

// Round-end banner: "{winner} takes round n", or, on the final summary, the
// game champion's "{name} wins the game", plus a personal VICTORY/DEFEAT
// verdict and the gold earned this round (fighters only; spectators get a
// neutral note). Fades in fast, then holds for the rest of the summary.
function drawRoundEndBanner(view, vs, players, myId) {
  const { ctx, w } = view;
  const rs = vs.roundSummary;
  const elapsed = ROUND.SUMMARY_TIME - (fin(vs.phaseT) ? vs.phaseT : 0);
  const alpha = Math.max(0, Math.min(1, elapsed / 0.3));
  const winner = rs.winner != null ? players.find(p => p && p.id === rs.winner) : null;
  let title;
  if (rs.final) {
    // The game is decided on kills, not on who took the last round, and since
    // round 21.3 on TEAM kills against 15 x size, which is rankTeams()' order
    // (a lobby of solo teams ranks identically to the old per-player sort).
    // `!p.clone`: Decoy mirages are drawn from this same list (client/main.js
    // builds them out of their caster's entry), and a mirage must never count
    // as a body in the standings. The sim already clears them at round end;
    // this is the belt-and-braces half.
    const fs = players.filter(p => p && !p.spectator && !p.clone);
    const top = rankTeams(fs)[0];
    const champ = fs.slice().sort((a, b) =>
      (b.kills || 0) - (a.kills || 0) || (a.deaths || 0) - (b.deaths || 0) || (b.gold || 0) - (a.gold || 0))
      .find(p => !top || p.team === top.team);
    title = !top ? 'The game is over'
      : top.size > 1 ? `Team ${top.team} wins the game`
      : champ ? `${champ.name} wins the game` : 'The game is over';
  } else {
    // teams (round 21.3): several survivors mean a TEAM took the round, so the
    // banner names the team rather than reading "nobody survives"
    const team = Array.isArray(rs.winners) ? rs.winners : [];
    title = winner ? `${winner.name} takes round ${rs.n}`
      : team.length > 1 ? `Team ${rs.winTeam} takes round ${rs.n}`
      : `Nobody survives round ${rs.n}`;
  }

  ctx.save();
  ctx.globalAlpha = alpha;

  // dark band so the text stays readable over the arena
  const bandH = 190;   // v8: room for the painted crest, in its own row
  const band = ctx.createLinearGradient(0, view.cy - bandH, 0, view.cy + bandH);
  band.addColorStop(0, 'rgba(10, 6, 4, 0)');
  band.addColorStop(0.28, 'rgba(10, 6, 4, 0.78)');
  band.addColorStop(0.72, 'rgba(10, 6, 4, 0.78)');
  band.addColorStop(1, 'rgba(10, 6, 4, 0)');
  ctx.fillStyle = band;
  ctx.fillRect(0, view.cy - bandH, w, bandH * 2);

  ctx.textAlign = 'center';
  let size = 42; // shrink to fit long names on narrow screens
  do { ctx.font = `small-caps 500 ${size}px Georgia, serif`; size -= 4; }
  while (size > 18 && ctx.measureText(title).width > w * 0.92);
  ctx.fillStyle = '#e8d9b0';
  ctx.shadowColor = 'rgba(0, 0, 0, 0.85)'; ctx.shadowBlur = 14;
  ctx.fillText(title, view.cx, view.cy - 78);
  ctx.shadowBlur = 0;

  // my verdict + income (fighters only; a spectator gets a neutral note)
  const income = rs.income && typeof rs.income === 'object' ? rs.income : null;
  if (vs.me && vs.me.spectator) {
    if (rs.final) {
      ctx.font = 'small-caps 700 30px Georgia, serif';
      ctx.fillStyle = '#9a8d80';
      ctx.fillText('Game over', view.cx, view.cy + 14);
    }
  } else if (myId && income && fin(+income[myId])) {
    // a surviving TEAMMATE won it too; `winners` is every survivor paid the
    // round-win gold, so the verdict never says "defeat" to a winner
    const won = Array.isArray(rs.winners) ? rs.winners.includes(myId) : rs.winner === myId;
    // v8 (Sam): the painted VICTORY / DEFEAT crest, with the drawn words as the
    // fallback so the verdict is never missing while the art loads
    const crest = ROUND_ART[won ? 'victory' : 'defeat'];
    if (crest && crest.complete && crest.naturalWidth) {
      const cw = Math.min(190, w * 0.34), ch = cw * crest.naturalHeight / crest.naturalWidth;
      ctx.drawImage(crest, view.cx - cw / 2, view.cy + 4 - ch / 2, cw, ch);
    } else {
      ctx.font = 'small-caps 700 30px Georgia, serif';
      ctx.fillStyle = won ? '#f0b64a' : '#9a8d80';
      if (won) { ctx.shadowColor = 'rgba(240, 182, 74, 0.5)'; ctx.shadowBlur = 18; }
      ctx.fillText(won ? 'victory' : 'defeat', view.cx, view.cy + 24);
      ctx.shadowBlur = 0;
    }
    // the gold coin rides beside the amount
    const coin = ROUND_ART.gold;
    const amount = `+${+income[myId]} gold`;
    ctx.font = '15px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillStyle = '#f0b64a';
    if (coin && coin.complete && coin.naturalWidth) {
      const cs = 26, tw = ctx.measureText(amount).width;
      ctx.drawImage(coin, view.cx - (tw + cs + 6) / 2, view.cy + 62, cs, cs);
      ctx.textAlign = 'left';
      ctx.fillText(amount, view.cx - (tw + cs + 6) / 2 + cs + 6, view.cy + 80);
      ctx.textAlign = 'center';
    } else {
      ctx.fillText(amount, view.cx, view.cy + 74);
    }
    // itemized: exactly where this round's gold came from
    const d = rs.detail && typeof rs.detail === 'object' ? rs.detail[myId] : null;
    if (d && typeof d === 'object') {
      const parts = [];
      if (fin(+d.base) && d.base > 0) parts.push(`${d.base} round`);
      if (fin(+d.stipend) && d.stipend > 0) parts.push(`${d.stipend} stipend`);
      if (fin(+d.kills) && d.kills > 0) parts.push(`${d.kills} kills`);
      if (fin(+d.bounty) && d.bounty > 0) parts.push(`${d.bounty} bounty`);
      if (fin(+d.win) && d.win > 0) parts.push(`${d.win} round win`);
      if (fin(+d.first) && d.first > 0) parts.push(`${d.first} first death`);
      if (parts.length > 1) {
        ctx.font = '12px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.fillStyle = '#9a8d80';
        ctx.fillText(parts.join(' · '), view.cx, view.cy + 106);
      }
    }
  }
  ctx.restore();
}

function drawFx(view, fx, now, baseAlpha = 1, vs = null) {
  const { ctx, scale } = view;
  for (const f of fx) {
    if (!f) continue;
    const age = (now - f.at) / 1000;
    const k = age / f.dur;
    if (!fin(k) || k >= 1 || k < 0) continue;
    if (!(fin(f.x) && fin(f.y))) continue; // skip malformed events
    const a = 1 - k;
    switch (f.type) {
      case 'vampGulp': {
        // one blood mark flying home: victim (f.x/f.y) → the vampire's CURRENT
        // body, resolved every frame so the pip tracks a moving drinker; if the
        // vampire left the wire (died mid-flight), the pip just fades in place
        const dst = vs && Array.isArray(vs.players)
          ? vs.players.find(p => p && p.id === f.id) : null;
        const x0 = view.sx(f.x), y0 = view.sy(f.y);
        const x1 = dst && fin(dst.x) ? view.sx(dst.x) : x0;
        const y1 = dst && fin(dst.y) ? view.sy(dst.y) : y0;
        const e = k * k * (3 - 2 * k);              // ease: leaves slow, lands fast
        const px = x0 + (x1 - x0) * e, py = y0 + (y1 - y0) * e;
        ctx.fillStyle = `rgba(220, 50, 80, ${0.9 * a + 0.1})`;
        ctx.beginPath(); ctx.arc(px, py, 3.4 * (0.8 + 0.4 * a), 0, Math.PI * 2); ctx.fill();
        // a short trailing streak back toward the victim
        ctx.strokeStyle = `rgba(220, 50, 80, ${0.35 * a})`;
        ctx.lineWidth = 2;
        const bk = Math.max(0, e - 0.12);
        ctx.beginPath();
        ctx.moveTo(x0 + (x1 - x0) * bk, y0 + (y1 - y0) * bk);
        ctx.lineTo(px, py);
        ctx.stroke();
        break;
      }
      case 'boom': {
        const x = view.sx(f.x), y = view.sy(f.y);
        ctx.strokeStyle = `rgba(255, 150, 60, ${a})`;
        ctx.lineWidth = 3;
        ctx.beginPath(); ctx.arc(x, y, (2 + 26 * k) * scale * 0.28, 0, Math.PI * 2); ctx.stroke();
        const g = ctx.createRadialGradient(x, y, 0, x, y, 2.4 * scale * (0.4 + k));
        g.addColorStop(0, `rgba(255, 220, 140, ${a * 0.8})`);
        g.addColorStop(1, 'rgba(255, 90, 20, 0)');
        ctx.fillStyle = g;
        ctx.beginPath(); ctx.arc(x, y, 2.4 * scale * (0.4 + k), 0, Math.PI * 2); ctx.fill();
        break;
      }
      case 'boltHit': {
        // the sky-bolt lands: a jagged vertical strike from above, then the
        // blast ring expanding to the zone's true radius (the falloff edge)
        const x = view.sx(f.x), y = view.sy(f.y);
        const tint = BOLT_TINTS[Math.min(Math.max((+f.level || 1) - 1, 0), 2)];
        const top = Math.max(0, y - 190);
        ctx.strokeStyle = `rgba(${tint}, ${a})`;
        ctx.lineWidth = 3 * a + 1;
        ctx.beginPath();
        ctx.moveTo(x, top);
        const segs = 6;
        for (let i = 1; i < segs; i++) {
          const tt = i / segs;
          const jx = (Math.sin(i * 12.9898 + f.at) * 0.5) * 12 * a;
          ctx.lineTo(x + jx, top + (y - top) * tt);
        }
        ctx.lineTo(x, y);
        ctx.stroke();
        const R = (fin(+f.r) ? +f.r : 2.2) * scale;
        ctx.lineWidth = 2.5 * a + 0.5;
        ctx.beginPath(); ctx.arc(x, y, R * (0.3 + 0.7 * k), 0, Math.PI * 2); ctx.stroke();
        const g = ctx.createRadialGradient(x, y, 0, x, y, R);
        g.addColorStop(0, `rgba(255, 255, 255, ${a * 0.7})`);
        g.addColorStop(1, `rgba(${tint}, 0)`);
        ctx.fillStyle = g;
        ctx.beginPath(); ctx.arc(x, y, R, 0, Math.PI * 2); ctx.fill();
        break;
      }
      case 'hit': {
        const x = view.sx(f.x), y = view.sy(f.y) - 18 - 26 * k;
        // Momentum: the earned ramp is split off the total and printed ABOVE the
        // damage in white. AGENTS.md scar: this element ramped correctly for
        // weeks and still read as broken, because a bigger red number is not a
        // number you can see growing. The white one is the feedback.
        const bonus = +f.bonus || 0;
        const base = (+f.amount || 0) - bonus;
        ctx.font = '700 15px ui-monospace, Menlo, monospace';
        // malady DoT ticks are green; normal hits stay ember-red
        ctx.fillStyle = f.poison ? `rgba(130, 220, 110, ${a})` : `rgba(255, 120, 80, ${a})`;
        ctx.fillText(String(Math.round(base)), x, y);
        if (bonus >= 0.5) {
          ctx.font = '700 13px ui-monospace, Menlo, monospace';
          ctx.fillStyle = `rgba(255, 255, 255, ${a})`;
          ctx.fillText(`+${Math.round(bonus)}`, x, y - 15);
        }
        break;
      }
      case 'lifesteal': {
        // lifesteal payout, on the HEALER's body: a big green "+N hp" and a
        // rising blood ring. Round 16 (Remi): EVERY lifesteal heal >= 1 hp gets
        // this (Blood Sword and vampire gulps included alike). The
        // sword was deliberately silent before and read as broken because of it.
        const x = view.sx(f.x), y = view.sy(f.y) - 22 - 34 * k;
        const amt = Math.round(+f.amount || 0);
        // round 18.1 (Remi): the SIZE carries the magnitude. Round 21.8 (Remi:
        // "everyone has some lifesteal, so 1s and 2s are all over the screen"):
        // the FLOOR dropped 10px → 6px and the curve is now concave, so the
        // crumbs whisper while everything that matters keeps its old presence;
        // +1 6px, +2 9px, +5 12px, +10 15px (was 13), +20 18px, +50 and up 26px,
        // the ceiling unchanged. Revert = the old linear `10 + 16 * amt/50`.
        const px = Math.round(6 + 20 * Math.sqrt(
          Math.min(Math.max(amt - 1, 0), 49) / 49));
        ctx.save();
        ctx.textAlign = 'center';
        ctx.font = `700 ${px}px ui-monospace, Menlo, monospace`;
        ctx.fillStyle = `rgba(120, 235, 140, ${a})`;
        ctx.shadowColor = 'rgba(0, 0, 0, 0.8)'; ctx.shadowBlur = 8;
        ctx.fillText(`+${amt} hp`, x, y);
        ctx.shadowBlur = 0;
        ctx.strokeStyle = `rgba(224, 64, 90, ${a * 0.9})`;
        ctx.lineWidth = 3 * a + 1;
        ctx.beginPath();
        ctx.arc(view.sx(f.x), view.sy(f.y), (1.2 + 2.6 * k) * scale, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
        break;
      }
      case 'refund': {
        // arcane lv3: a landed fireball just refunded every cooldown; an
        // hourglass over the caster and a ring winding INWARD (time coming back)
        const x = view.sx(f.x), y = view.sy(f.y);
        ctx.save();
        ctx.strokeStyle = `rgba(200, 180, 255, ${a})`;
        ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(x, y, (3.2 - 2.0 * k) * scale, 0, Math.PI * 2); ctx.stroke();
        ctx.textAlign = 'center';
        ctx.font = '14px serif';
        ctx.fillText('⏳', x, y - 26 - 14 * k);
        ctx.restore();
        break;
      }
      case 'gold': {
        // midas payout: a small "+1g" drifting up in gold
        const x = view.sx(f.x), y = view.sy(f.y) - 10 - 20 * k;
        ctx.font = '700 13px ui-monospace, Menlo, monospace';
        ctx.fillStyle = `rgba(240, 182, 74, ${a})`;
        ctx.fillText(`+${Math.round(+f.amount || 1)}g`, x, y);
        break;
      }
      case 'grow': {
        // brief brown pulse (a stone pillar rising)
        const x = view.sx(f.x), y = view.sy(f.y);
        ctx.strokeStyle = `rgba(170, 120, 70, ${a})`;
        ctx.lineWidth = 3;
        ctx.beginPath(); ctx.arc(x, y, (1.4 + 1.6 * k) * scale, 0, Math.PI * 2); ctx.stroke();
        break;
      }
      // Guardian Angel (issue #3): the death that did not happen. A gold halo
      // rising off the body plus two wing arcs — loud enough that everyone
      // reads "they should be dead", and it says nothing about whose item it
      // was (the event carries no player id on purpose).
      case 'angel': {
        const x = view.sx(f.x), y = view.sy(f.y);
        // the shockwave, drawn well outside the body so it is never lost under
        // the HP bar (the round-16 scar: an fx under the bar reads as nothing)
        ctx.strokeStyle = `rgba(255, 236, 180, ${a})`;
        ctx.lineWidth = 4;
        ctx.beginPath(); ctx.arc(x, y, (1.4 + 5 * k) * scale, 0, Math.PI * 2); ctx.stroke();
        // two wings sweeping open from the shoulders
        ctx.strokeStyle = `rgba(255, 255, 255, ${a})`;
        ctx.lineWidth = 3;
        for (const s of [-1, 1]) {
          ctx.beginPath();
          ctx.arc(x + s * (1.2 + 1.8 * k) * scale, y - 0.4 * scale, (1.6 + 1.6 * k) * scale,
            s > 0 ? -2.2 : 1.0, s > 0 ? 1.0 : -2.2);
          ctx.stroke();
        }
        // and the halo, climbing clear of the name plate
        const hy = y - (2.4 + 3.4 * k) * scale;
        ctx.strokeStyle = `rgba(255, 226, 120, ${a})`;
        ctx.lineWidth = 5;
        ctx.beginPath();
        ctx.ellipse(x, hy, 1.5 * scale, 0.5 * scale, 0, 0, Math.PI * 2);
        ctx.stroke();
        break;
      }
      case 'rubble': {
        // terra lv3 Demolisher: the pillar shatters. Obsidian shards fly out,
        // decelerate and fade, over a settling dust ring. Fragment angles are
        // derived from `f.at` so the same break looks the same every frame.
        const x = view.sx(f.x), y = view.sy(f.y);
        const R = (fin(+f.r) ? +f.r : 1.6) * scale;
        const ease = 1 - (1 - k) * (1 - k);      // fast out, then settles
        // dust ring, only in the first half
        if (k < 0.5) {
          const da = (1 - k * 2) * 0.45;
          ctx.strokeStyle = `rgba(150, 128, 105, ${da})`;
          ctx.lineWidth = 3;
          ctx.beginPath(); ctx.arc(x, y, R * (0.7 + 1.5 * k), 0, Math.PI * 2); ctx.stroke();
        }
        for (let i = 0; i < 9; i++) {
          const seed = Math.sin(i * 37.1 + f.at * 0.013) * 43758.5453;
          const rnd = seed - Math.floor(seed);
          const ang = (i / 9) * Math.PI * 2 + rnd * 0.7;
          const reach = R * (0.9 + rnd * 1.3);
          const fx0 = x + Math.cos(ang) * reach * ease;
          const fy0 = y + Math.sin(ang) * reach * ease + R * 0.5 * ease * ease;
          const s = R * (0.16 + rnd * 0.22) * (1 - 0.35 * k);
          ctx.save();
          ctx.translate(fx0, fy0);
          ctx.rotate(ang + k * (1.5 + rnd * 3));
          ctx.fillStyle = `rgba(${52 + rnd * 30 | 0}, ${42 + rnd * 24 | 0}, ${34 + rnd * 20 | 0}, ${a})`;
          ctx.beginPath();
          ctx.moveTo(-s, -s * 0.7); ctx.lineTo(s * 0.9, -s * 0.4);
          ctx.lineTo(s * 0.6, s * 0.8); ctx.lineTo(-s * 0.8, s * 0.5);
          ctx.closePath(); ctx.fill();
          ctx.strokeStyle = `rgba(255, 150, 70, ${a * 0.35})`;
          ctx.lineWidth = 1;
          ctx.stroke();
          ctx.restore();
        }
        break;
      }
      case 'death': {
        const x = view.sx(f.x), y = view.sy(f.y);
        ctx.font = `${Math.round(18 * scale / 8 + 14)}px serif`;
        ctx.globalAlpha = a * baseAlpha;
        ctx.fillText('💀', x, y - 20 * k);
        ctx.globalAlpha = baseAlpha;
        ctx.strokeStyle = `rgba(200, 60, 30, ${a})`;
        ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(x, y, 40 * k, 0, Math.PI * 2); ctx.stroke();
        break;
      }
      case 'kill': {
        // you scored a kill: golden banner rising above the arena center, with
        // a shockwave off the corpse so the hit reads as an event, not a number
        const pop = Math.min(1, k * 7); // snaps to full size in ~0.2 s, then drifts
        ctx.save();
        ctx.textAlign = 'center';
        ctx.font = `small-caps 700 ${Math.round(26 + 14 * pop)}px Georgia, serif`;
        ctx.fillStyle = `rgba(240, 182, 74, ${a})`;
        ctx.shadowColor = 'rgba(255, 140, 40, 0.75)'; ctx.shadowBlur = 22;
        ctx.fillText('⚔ kill', view.cx, view.cy - 110 - 30 * k);
        ctx.shadowBlur = 0;
        ctx.strokeStyle = `rgba(240, 182, 74, ${a * 0.8})`;
        ctx.lineWidth = 4 * a + 1;
        ctx.beginPath();
        ctx.arc(view.sx(f.x), view.sy(f.y), (1 + 5 * k) * scale, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
        break;
      }
      case 'multikill': {
        // MASSACRE has to feel like one: yours owns the middle of the screen
        // with a red flash behind it, someone else's is a shout over their body
        const pop = Math.min(1, k * 8);
        ctx.save();
        ctx.textAlign = 'center';
        const label = String(f.name || 'Multi Kill');
        if (f.mine) {
          const flash = Math.max(0, 1 - k * 3);
          if (flash > 0) {
            const g = ctx.createRadialGradient(view.cx, view.cy, 0, view.cx, view.cy,
              Math.hypot(view.w, view.h) / 2);
            g.addColorStop(0, 'rgba(192, 57, 43, 0)');
            g.addColorStop(1, `rgba(192, 57, 43, ${0.42 * flash})`);
            ctx.fillStyle = g;
            ctx.fillRect(0, 0, view.w, view.h);
          }
          const size = Math.round((34 + 5 * Math.min(+f.n || 2, 6)) * (0.5 + 0.5 * pop));
          ctx.font = `small-caps 700 ${size}px Georgia, serif`;
          ctx.fillStyle = `rgba(255, 236, 200, ${a})`;
          ctx.shadowColor = 'rgba(220, 60, 30, 0.9)'; ctx.shadowBlur = 26;
          ctx.fillText(label, view.cx, view.cy - 150 - 24 * k);
          ctx.shadowBlur = 0;
          ctx.font = '13px ui-monospace, Menlo, monospace';
          ctx.fillStyle = `rgba(240, 182, 74, ${a})`;
          ctx.fillText(`${+f.n || 2} kills in a row`, view.cx, view.cy - 118 - 24 * k);
        } else {
          ctx.font = 'small-caps 700 20px Georgia, serif';
          ctx.fillStyle = `rgba(255, 150, 110, ${a})`;
          ctx.shadowColor = 'rgba(0, 0, 0, 0.85)'; ctx.shadowBlur = 10;
          ctx.fillText(label, view.sx(f.x), view.sy(f.y) - 46 - 22 * k);
          ctx.shadowBlur = 0;
        }
        ctx.restore();
        break;
      }
      case 'zap': {
        // issue #9: the storm arc — a jagged 3-segment bolt between two points
        const x1 = view.sx(f.x1), y1 = view.sy(f.y1);
        const x2 = view.sx(f.x2), y2 = view.sy(f.y2);
        ctx.save();
        ctx.strokeStyle = `rgba(255, 240, 160, ${a})`;
        ctx.lineWidth = 2.5;
        const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
        const dx2 = x2 - x1, dy2 = y2 - y1, len = Math.hypot(dx2, dy2) || 1;
        const jx = -dy2 / len * 7, jy = dx2 / len * 7;
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(mx + jx, my + jy);
        ctx.lineTo(mx - jx * 0.5, my - jy * 0.5);
        ctx.lineTo(x2, y2);
        ctx.stroke();
        ctx.restore();
        break;
      }
      case 'dark': {
        // a dark mark landed: violet ring + the count toward the blackout
        const x = view.sx(f.x), y = view.sy(f.y);
        ctx.save();
        ctx.strokeStyle = `rgba(180, 130, 255, ${a})`;
        ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(x, y, (2.4 - 1.2 * k) * scale, 0, Math.PI * 2); ctx.stroke();
        if (fin(+f.stacks) && fin(+f.of)) {
          ctx.textAlign = 'center';
          ctx.font = '700 12px ui-monospace, Menlo, monospace';
          ctx.fillStyle = `rgba(200, 160, 255, ${a})`;
          ctx.fillText(`🌑 ${+f.stacks}/${+f.of}`, x, y - 30 - 14 * k);
        }
        ctx.restore();
        break;
      }
      case 'blinded': {
        // the blackout takes them: a collapsing dark iris on the body
        const x = view.sx(f.x), y = view.sy(f.y);
        ctx.save();
        const R = (4.5 - 3 * k) * scale;
        const g2 = ctx.createRadialGradient(x, y, 0, x, y, R);
        g2.addColorStop(0, `rgba(10, 2, 20, ${a})`);
        g2.addColorStop(0.7, `rgba(60, 20, 110, ${a * 0.7})`);
        g2.addColorStop(1, 'rgba(60, 20, 110, 0)');
        ctx.fillStyle = g2;
        ctx.beginPath(); ctx.arc(x, y, R, 0, Math.PI * 2); ctx.fill();
        ctx.restore();
        break;
      }
      case 'frost': {
        // one more stack landed: a thin icy ring plus the count toward the pop
        const x = view.sx(f.x), y = view.sy(f.y);
        ctx.save();
        ctx.strokeStyle = `rgba(160, 216, 255, ${a})`;
        ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(x, y, (2.4 - 1.2 * k) * scale, 0, Math.PI * 2); ctx.stroke();
        if (fin(+f.stacks) && fin(+f.of)) {
          ctx.textAlign = 'center';
          ctx.font = '700 12px ui-monospace, Menlo, monospace';
          ctx.fillStyle = `rgba(168, 216, 255, ${a})`;
          ctx.fillText(`❄ ${+f.stacks}/${+f.of}`, x, y - 30 - 14 * k);
        }
        ctx.restore();
        break;
      }
      case 'gale': {
        // one more gust stacked: a thin pale ring and the count toward the burst.
        // Deliberately quieter than frost's; this one fires on EVERY gale hit
        // and the loud cue belongs to the detonation.
        const x = view.sx(f.x), y = view.sy(f.y);
        ctx.save();
        ctx.strokeStyle = `rgba(230, 242, 255, ${a * 0.85})`;
        ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.arc(x, y, (2.6 - 1.3 * k) * scale, 0, Math.PI * 2); ctx.stroke();
        if (fin(+f.stacks) && fin(+f.of)) {
          ctx.textAlign = 'center';
          ctx.font = '700 12px ui-monospace, Menlo, monospace';
          ctx.fillStyle = `rgba(230, 242, 255, ${a})`;
          ctx.fillText(`🌪 ${+f.stacks}/${+f.of}`, x, y - 30 - 14 * k);
        }
        ctx.restore();
        break;
      }
      case 'galeBurst': {
        // the 3rd stack spent: a hard expanding shockwave with swept streaks
        // curling off it, plus the word. This is the whole point of the rework;
        // an enormous shove must never arrive without an explanation on screen.
        const x = view.sx(f.x), y = view.sy(f.y);
        ctx.save();
        ctx.strokeStyle = `rgba(235, 246, 255, ${a})`;
        ctx.lineWidth = 4 * a + 1;
        ctx.beginPath(); ctx.arc(x, y, (1 + 7 * k) * scale, 0, Math.PI * 2); ctx.stroke();
        ctx.lineWidth = 2 * a + 0.5;
        for (let i = 0; i < 7; i++) {
          const ang = (i / 7) * Math.PI * 2 + f.at * 3;
          const r0 = (1.5 + 4.5 * k) * scale, r1 = r0 + 2.2 * scale;
          ctx.beginPath();
          ctx.arc(x, y, (r0 + r1) / 2, ang, ang + 0.7 + 0.6 * k);
          ctx.stroke();
        }
        ctx.textAlign = 'center';
        ctx.font = 'small-caps 700 20px Georgia, serif';
        ctx.fillStyle = `rgba(235, 246, 255, ${a})`;
        ctx.shadowColor = 'rgba(0, 0, 0, 0.8)'; ctx.shadowBlur = 10;
        ctx.fillText('gust!', x, y - 40 - 16 * k);
        ctx.restore();
        break;
      }
      case 'midasMark': {
        // a mark just landed: one quiet gold ring; the LOUD cue is the +1 g
        // popup when it cashes (the existing 'gold' floater)
        const x = view.sx(f.x), y = view.sy(f.y);
        ctx.strokeStyle = `rgba(255, 208, 70, ${a * 0.9})`;
        ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.arc(x, y, (2.4 - 1.2 * k) * scale, 0, Math.PI * 2); ctx.stroke();
        break;
      }
      case 'infected': {
        // malady just took a body: one sick green burst + the germ itself;
        // the ongoing state is the aura circle and green tint, this is the
        // one-shot "you caught it" moment
        const x = view.sx(f.x), y = view.sy(f.y);
        ctx.save();
        ctx.strokeStyle = `rgba(140, 220, 110, ${a})`;
        ctx.lineWidth = 3 * a + 1;
        ctx.beginPath(); ctx.arc(x, y, (1 + 4 * k) * scale, 0, Math.PI * 2); ctx.stroke();
        ctx.textAlign = 'center';
        ctx.font = `${Math.round(13 + 6 * k)}px serif`;
        ctx.fillText('🦠', x, y - 18 - 20 * k);
        ctx.restore();
        break;
      }
      case 'angerClaim': {
        // a red mark just got claimed: one hard little red burst + the brand.
        // Small on purpose; the permanent reward lives on the scoreboard tag.
        const x = view.sx(f.x), y = view.sy(f.y);
        ctx.save();
        ctx.strokeStyle = `rgba(255, 80, 60, ${a})`;
        ctx.lineWidth = 3 * a + 1;
        ctx.beginPath(); ctx.arc(x, y, (1 + 4 * k) * scale, 0, Math.PI * 2); ctx.stroke();
        ctx.textAlign = 'center';
        ctx.font = `${Math.round(11 + 5 * k)}px serif`;
        ctx.fillText('🔴', x, y - 18 - 18 * k);
        ctx.restore();
        break;
      }
      case 'frostBreak': {
        // the 3rd stack detonating: shards, and the verdict in words
        const x = view.sx(f.x), y = view.sy(f.y);
        ctx.save();
        ctx.strokeStyle = `rgba(200, 240, 255, ${a})`;
        ctx.lineWidth = 3 * a + 1;
        ctx.beginPath(); ctx.arc(x, y, (1 + 5 * k) * scale, 0, Math.PI * 2); ctx.stroke();
        for (let i = 0; i < 8; i++) {
          const ang = (i / 8) * Math.PI * 2 + f.at;
          const r0 = (1 + 3.4 * k) * scale, r1 = r0 + 0.9 * scale;
          ctx.beginPath();
          ctx.moveTo(x + Math.cos(ang) * r0, y + Math.sin(ang) * r0);
          ctx.lineTo(x + Math.cos(ang) * r1, y + Math.sin(ang) * r1);
          ctx.stroke();
        }
        ctx.textAlign = 'center';
        ctx.font = 'small-caps 700 20px Georgia, serif';
        ctx.fillStyle = `rgba(200, 240, 255, ${a})`;
        ctx.shadowColor = 'rgba(0, 0, 0, 0.8)'; ctx.shadowBlur = 10;
        ctx.fillText(f.stun ? 'frozen solid' : 'chilled', x, y - 40 - 16 * k);
        ctx.restore();
        break;
      }
      case 'teleport': {
        const x = view.sx(f.x), y = view.sy(f.y);
        ctx.strokeStyle = `rgba(190, 140, 255, ${a})`;
        ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(x, y, (1.6 - 1.2 * k) * scale, 0, Math.PI * 2); ctx.stroke();
        break;
      }
      case 'meteorHit': {
        // impact: heavy expanding shockwave + hot flash
        const x = view.sx(f.x), y = view.sy(f.y);
        const R3 = (fin(+f.r) ? +f.r : 6) * scale;
        ctx.strokeStyle = `rgba(255, 120, 40, ${a})`;
        ctx.lineWidth = 5 * a + 1;
        ctx.beginPath(); ctx.arc(x, y, R3 * (0.4 + 0.8 * k), 0, Math.PI * 2); ctx.stroke();
        const g3 = ctx.createRadialGradient(x, y, 0, x, y, R3);
        g3.addColorStop(0, `rgba(255, 230, 160, ${a * 0.9})`);
        g3.addColorStop(1, 'rgba(255, 90, 20, 0)');
        ctx.fillStyle = g3;
        ctx.beginPath(); ctx.arc(x, y, R3, 0, Math.PI * 2); ctx.fill();
        break;
      }
      case 'craterBurst': {
        // 24.1: the ground gives way: dark rock shards fly out while a lava
        // geyser climbs, hangs, and falls back into the fresh pool
        const x = view.sx(f.x), y = view.sy(f.y);
        const cr = (fin(+f.crater) ? +f.crater : 3) * scale;
        // shards: deterministic per-event fan (seeded by f.at), gone by k=0.5
        if (k < 0.5) {
          const ka = k / 0.5;
          ctx.fillStyle = `rgba(30, 22, 18, ${1 - ka})`;
          for (let i = 0; i < 9; i++) {
            const ang = (i / 9) * Math.PI * 2 + (f.at % 7);
            const d = cr * (0.4 + 1.6 * ka);
            const sx2 = x + Math.cos(ang) * d, sy2 = y + Math.sin(ang) * d - 14 * ka * (1 - ka) * 4;
            ctx.beginPath(); ctx.arc(sx2, sy2, 2.6 * (1 - ka) + 0.6, 0, Math.PI * 2); ctx.fill();
          }
        }
        // the geyser: a column that rises fast and collapses (peak ~k=0.35)
        const lift = Math.sin(Math.min(1, k / 0.7) * Math.PI);
        const gh = cr * 2.2 * lift;
        if (gh > 1) {
          const gg = ctx.createLinearGradient(x, y, x, y - gh);
          gg.addColorStop(0, `rgba(255, 120, 40, ${0.85 * a})`);
          gg.addColorStop(0.6, `rgba(255, 170, 60, ${0.7 * a})`);
          gg.addColorStop(1, 'rgba(255, 220, 120, 0)');
          ctx.fillStyle = gg;
          ctx.beginPath();
          ctx.ellipse(x, y - gh / 2, cr * 0.35 * (1 - 0.4 * k), gh / 2, 0, 0, Math.PI * 2);
          ctx.fill();
          // droplets at the crown
          ctx.fillStyle = `rgba(255, 190, 80, ${0.8 * a})`;
          for (let i = 0; i < 5; i++) {
            const ang = (i / 5) * Math.PI * 2 + k * 6;
            ctx.beginPath();
            ctx.arc(x + Math.cos(ang) * cr * 0.5 * k * 2, y - gh + Math.sin(ang) * 3, 1.6, 0, Math.PI * 2);
            ctx.fill();
          }
        }
        break;
      }
      case 'mineHit': {
        // the trap springs: amber shockwave at the true trigger ring
        const x = view.sx(f.x), y = view.sy(f.y);
        const Rn = (fin(+f.r) ? +f.r : 1.32) * scale;
        ctx.strokeStyle = `rgba(255, 190, 60, ${a})`;
        ctx.lineWidth = 4 * a + 1;
        ctx.beginPath(); ctx.arc(x, y, Rn * (0.3 + 0.9 * k), 0, Math.PI * 2); ctx.stroke();
        const gn = ctx.createRadialGradient(x, y, 0, x, y, Rn);
        gn.addColorStop(0, `rgba(255, 235, 170, ${a * 0.8})`);
        gn.addColorStop(1, 'rgba(255, 150, 30, 0)');
        ctx.fillStyle = gn;
        ctx.beginPath(); ctx.arc(x, y, Rn, 0, Math.PI * 2); ctx.fill();
        break;
      }
      case 'repulse': {
        // RADIUS-TRUE blast ring (round 21.0). `f.r` is the spell's own radius
        // straight off the event: the ring eases out to it in the first third
        // of its life and then HOLDS there, so the circle you see is exactly
        // the circle that got shoved. Short and loud on purpose (0.4 s, set in
        // main.js); the old ring only reached full size as it faded to zero,
        // so nobody could read the real reach.
        const x = view.sx(f.x), y = view.sy(f.y);
        const R4 = (fin(+f.r) ? +f.r : 9) * scale;
        const e = Math.min(1, k / 0.35);
        const rr = R4 * (1 - (1 - e) * (1 - e));
        if (rr > 0.5) {
          const g4 = ctx.createRadialGradient(x, y, rr * 0.5, x, y, rr);
          g4.addColorStop(0, 'rgba(255, 190, 60, 0)');
          g4.addColorStop(1, `rgba(255, 205, 85, ${a * 0.38})`);
          ctx.fillStyle = g4;
          ctx.beginPath(); ctx.arc(x, y, rr, 0, Math.PI * 2); ctx.fill();
        }
        ctx.strokeStyle = `rgba(255, 248, 210, ${a})`;
        ctx.lineWidth = 7 * a + 2;
        ctx.beginPath(); ctx.arc(x, y, rr, 0, Math.PI * 2); ctx.stroke();
        ctx.strokeStyle = `rgba(255, 130, 30, ${a * 0.95})`;
        ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(x, y, rr, 0, Math.PI * 2); ctx.stroke();
        break;
      }
      case 'catch': {
        // boomerang caught: small contracting ring in the boomerang's color
        const x = view.sx(f.x), y = view.sy(f.y);
        ctx.strokeStyle = `rgba(207, 232, 255, ${a})`;
        ctx.lineWidth = 2.5;
        ctx.beginPath(); ctx.arc(x, y, (2.2 - 1.6 * k) * scale, 0, Math.PI * 2); ctx.stroke();
        break;
      }
      case 'reflect': {
        const x = view.sx(f.x), y = view.sy(f.y);
        ctx.strokeStyle = `rgba(140, 210, 255, ${a})`;
        ctx.lineWidth = 3;
        ctx.beginPath(); ctx.arc(x, y, (1.8 + 2.5 * k) * scale, 0, Math.PI * 2); ctx.stroke();
        break;
      }
    }
  }
}
