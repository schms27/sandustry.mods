// Machine Overclock: speed and reliability settings for several machines.
// Read README.md for which calls are confirmed and where each comes from.

const api = sandkit.api;
const enums = sandkit.enums;
const engineApi = sandkit.engine.api;
const engineState = sandkit.engine.state;

const TAG = "[machine-overclock]";
const SIZE = 4; // Smelter and Condenser are 4x4 cells

// ---------------------------------------------------------------------------
// Settings: always validate, the value may be missing or the wrong type
// ---------------------------------------------------------------------------
function getNumber(key, fallback, min, max) {
  const v = api.settings.get(key);
  if (typeof v !== "number" || !Number.isFinite(v)) return fallback;
  return Math.max(min, Math.min(max, v));
}
const isDebug = () => api.settings.get("debugLog") === true;
const debug = (...args) => { if (isDebug()) console.log(TAG, ...args); };

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------
const typeCache = {};
function elementType(state, id) {
  if (typeCache[id] === undefined) {
    let t = null;
    try { t = engineApi.elements.getElementTypeFromId(state, id); } catch (e) { t = null; }
    typeCache[id] = t == null ? null : t;
  }
  return typeCache[id];
}
const lavaType = (state) => {
  const t = elementType(state, "lava");
  return t != null ? t : enums.ElementType.Lava;
};

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = arr[i]; arr[i] = arr[j]; arr[j] = tmp;
  }
  return arr;
}

// Pays for one cycle from an adjacent Thermal Relay, the same call the game's own Smelter uses.
// amount > 0 takes heat (relay must be at least that hot), amount < 0 takes cold.
function payFromRelay(state, s, amount) {
  const ht = engineApi.heatTransfer;
  if (!ht || typeof ht.consumeTemperatureNear !== "function") return false;
  return ht.consumeTemperatureNear(state, s.x, s.y, SIZE, SIZE, amount) === true;
}

// Fills `out` with the 16 cells around a 4x4 structure.
function perimeter(s, out) {
  out.length = 0;
  for (let i = 0; i < SIZE; i++) {
    out.push({ x: s.x + i, y: s.y - 1 });
    out.push({ x: s.x + i, y: s.y + SIZE });
    out.push({ x: s.x - 1, y: s.y + i });
    out.push({ x: s.x + SIZE, y: s.y + i });
  }
  return out;
}

// ---------------------------------------------------------------------------
// 1. Smelter: speed, failure chance. Heat from a Thermal Relay or lava below.
// ---------------------------------------------------------------------------
const smelterOffsets = [0, 1, 2, 3];
const lavaOffsets = [0, 1, 2, 3];

function smelterHeat(state, s) {
  if (payFromRelay(state, s, 10)) return true;
  const lava = lavaType(state);
  const belowY = s.y + SIZE;
  shuffle(lavaOffsets);
  for (let i = 0; i < SIZE; i++) {
    const x = s.x + lavaOffsets[i];
    if (engineApi.elements.getResolvedTypeAtPos(state, x, belowY) !== lava) continue;
    // Vanilla eats the lava 10% of the time.
    if (Math.random() < getNumber("smelterLavaUsePercent", 10, 0, 100) / 100) {
      engineApi.elements.removeAt(state, x, belowY);
    }
    return true;
  }
  return false;
}

function processSmelter(state, s) {
  try {
    const topY = s.y - 1;
    if (topY < 0) return;

    shuffle(smelterOffsets);
    let target = null;
    for (let i = 0; i < SIZE; i++) {
      const x = s.x + smelterOffsets[i];
      const elem = engineApi.elements.getResolvedTypeAtPos(state, x, topY);
      if (elem == null) continue;
      const recipe = engineApi.structures.recipes.getWeightedRecipe(state, "smelter", elem);
      if (recipe) { target = { x, elem, recipe }; break; }
    }
    if (!target) return;

    if (Math.random() < getNumber("smelterFailPercent", 25, 0, 90) / 100) return;
    if (!smelterHeat(state, s)) return;

    const { cellSize } = api.rendering.getGridMetrics();
    engineApi.effects.createEffect(state, "heatWave", cellSize * (s.x + 2), cellSize * (s.y + 2), {
      duration: 10000, maxRadius: 0.08, intensity: 0.6
    });

    if (engineApi.elements.getResolvedTypeAtPos(state, target.x, topY) !== target.elem) return;
    const out = engineApi.structures.recipes.selectWeightedOutput(target.recipe.outputs);
    engineApi.elements.removeAt(state, target.x, topY);
    if (out != null) engineApi.elements.createAt(state, target.x, topY, out);
    debug("smelter", target.elem, "->", out);
  } catch (err) {
    console.error(TAG, "smelter error:", err);
  }
}

// ---------------------------------------------------------------------------
// 2. Condenser (building id "thermofroster", recipe table "condenser").
//    Turns Florin into Florinol and Steam into Water on any side.
//    Cold from a Thermal Relay at -2 or below, or Freezing Ice on top.
// ---------------------------------------------------------------------------
const condenserCells = [];
const iceCells = [];

function condenserCold(state, s) {
  if (payFromRelay(state, s, -2)) return true;
  const ice = elementType(state, "freezingIce");
  if (ice == null) return false;
  const topY = s.y - 1;
  if (topY < 0) return false;
  iceCells.length = 0;
  for (let i = 0; i < SIZE; i++) iceCells.push(s.x + i);
  shuffle(iceCells);
  for (let i = 0; i < iceCells.length; i++) {
    const x = iceCells[i];
    if (engineApi.elements.getResolvedTypeAtPos(state, x, topY) !== ice) continue;
    if (Math.random() < getNumber("condenserIceUsePercent", 10, 0, 100) / 100) {
      engineApi.elements.removeAt(state, x, topY);
    }
    return true;
  }
  return false;
}

function processCondenser(state, s) {
  try {
    let budget = Math.round(getNumber("condenserCellsPerCycle", 2, 1, 16));
    shuffle(perimeter(s, condenserCells));
    for (let i = 0; i < condenserCells.length && budget > 0; i++) {
      const c = condenserCells[i];
      const elem = engineApi.elements.getResolvedTypeAtPos(state, c.x, c.y);
      if (elem == null) continue;
      const recipe = engineApi.structures.recipes.getWeightedRecipe(state, "condenser", elem);
      if (!recipe) continue;
      if (!condenserCold(state, s)) break;
      if (engineApi.elements.getResolvedTypeAtPos(state, c.x, c.y) !== elem) continue;
      const out = engineApi.structures.recipes.selectWeightedOutput(recipe.outputs);
      engineApi.elements.removeAt(state, c.x, c.y);
      if (out != null) engineApi.elements.createAt(state, c.x, c.y, out);
      const { cellSize } = api.rendering.getGridMetrics();
      engineApi.effects.createParticles(state, cellSize * (c.x + 0.5), cellSize * (c.y + 0.5), {
        count: 10, minSpeed: 70, maxSpeed: 180, color: 0xffffff,
        minSize: 0.4, maxSize: 1, minLifetime: 0.4, maxLifetime: 0.9
      });
      budget--;
      debug("condenser", elem, "->", out);
    }
  } catch (err) {
    console.error(TAG, "condenser error:", err);
  }
}

// ---------------------------------------------------------------------------
// 3. Snowmaker: needs 4 matching input cells on top and 1 energy.
//    Drops a cross of snow below. Vanilla waits 0.8 to 1.6 s between runs.
// ---------------------------------------------------------------------------
const CROSS_DX = [0, -1, 1, 0];
const CROSS_DY = [-1, 0, 0, 1];
const spawnSlots = [0, 1, 2, 3];

function nextSnowTime(now) {
  const base = getNumber("snowmakerDelayMs", 800, 50, 5000);
  return now + base + base * Math.random();
}

function processSnowmaker(state, s) {
  try {
    const now = state.store.meta.time;
    if (!s.data) s.data = {};
    if (s.data.showNoEnergyOverlay === undefined) s.data.showNoEnergyOverlay = false;
    if (!Number.isFinite(s.data.nextReadyAt)) s.data.nextReadyAt = nextSnowTime(now);
    if (now < s.data.nextReadyAt) return;
    s.data.showNoEnergyOverlay = false;

    const topY = s.y - 1;
    const first = engineApi.elements.getResolvedTypeAtPos(state, s.x, topY);
    const recipe = first == null ? undefined : engineApi.structures.recipes.getWeightedRecipe(state, "snowmaker", first);
    let full = recipe !== undefined && recipe !== null;
    for (let i = 0; i < 4 && full; i++) {
      if (engineApi.elements.getResolvedTypeAtPos(state, s.x + i, topY) !== recipe.input) full = false;
    }
    if (!full) { s.data.nextReadyAt = nextSnowTime(now); return; }

    if ((state.store.resources.energy || 0) < 1) {
      s.data.showNoEnergyOverlay = true;
      s.data.nextReadyAt = nextSnowTime(now);
      return;
    }

    shuffle(spawnSlots);
    let sx = 0, sy = 0, found = false;
    for (let n = 0; n < 4 && !found; n++) {
      const slot = spawnSlots[n];
      sx = s.x + 1 + (slot & 1);
      sy = s.y + 5 + (slot >> 1);
      let clear = true;
      for (let k = 0; k < 4; k++) {
        if (!engineApi.world.isCellEmpty(state, sx + CROSS_DX[k], sy + CROSS_DY[k])) { clear = false; break; }
      }
      if (clear) found = true;
    }
    if (!found) { s.data.nextReadyAt = nextSnowTime(now); return; }

    if (engineApi.energy.consume(state, 1) < 1) {
      s.data.showNoEnergyOverlay = true;
      s.data.nextReadyAt = nextSnowTime(now);
      return;
    }

    for (let i = 0; i < 4; i++) {
      if (engineApi.elements.getResolvedTypeAtPos(state, s.x + i, topY) === recipe.input) {
        engineApi.elements.removeAt(state, s.x + i, topY);
      }
    }
    for (let k = 0; k < 4; k++) {
      const x = sx + CROSS_DX[k], y = sy + CROSS_DY[k];
      if (!engineApi.world.isCellEmpty(state, x, y)) continue;
      const out = engineApi.structures.recipes.selectWeightedOutput(recipe.outputs);
      if (out != null) engineApi.elements.createAt(state, x, y, out);
    }
    const { cellSize } = api.rendering.getGridMetrics();
    engineApi.effects.createParticles(state, (sx + 0.5) * cellSize, (sy + 0.5) * cellSize, {
      count: 10, minSpeed: 40, maxSpeed: 90, color: 0xb8dce8,
      minSize: 0.35, maxSize: 0.85, minLifetime: 0.25, maxLifetime: 0.55
    });
    s.data.nextReadyAt = nextSnowTime(now);
    debug("snowmaker ran at", s.x, s.y);
  } catch (err) {
    console.error(TAG, "snowmaker error:", err);
  }
}

// ---------------------------------------------------------------------------
// Processor registration. Ids must match the game's own ones, or the engine refuses.
// ---------------------------------------------------------------------------
const MACHINES = [
  { id: "smelter",       enableKey: "smelterEnabled",   intervalMs: () => getNumber("smelterCycleMs", 500, 50, 2000),   process: processSmelter },
  { id: "thermofroster", enableKey: "condenserEnabled", intervalMs: () => getNumber("condenserCycleMs", 500, 50, 2000), process: processCondenser },
  { id: "snowmaker",     enableKey: "snowmakerEnabled", intervalMs: () => 100,                                           process: processSnowmaker }
];
const activeIntervals = {};

function applyProcessors(force) {
  for (const m of MACHINES) {
    if (api.settings.get(m.enableKey) === false) continue; // leaves the vanilla processor alone (until restart if it was on)
    const intervalMs = m.intervalMs();
    if (!force && activeIntervals[m.id] === intervalMs) continue;
    try {
      engineApi.structures.processing.register(engineState, m.id, {
        structureType: m.id,
        intervalMs,
        process: m.process
      });
      activeIntervals[m.id] = intervalMs;
      console.log(TAG, "registered", m.id, "every", intervalMs, "ms");
    } catch (err) {
      console.error(TAG, "register failed for", m.id, err);
    }
  }
}

// ---------------------------------------------------------------------------
// 4. Recipe yield: shrinks the "nothing happens" share of every recipe.
//    A recipe whose output chances add up to 50% fails half the time.
//    At 100% boost it never fails. Applies to every recipe table in the game,
//    including ones other mods add.
// ---------------------------------------------------------------------------
const TABLES = [
  { key: "smelters",       machine: "smelter",      kind: "outputs" },
  { key: "condensers",     machine: "condenser",    kind: "outputs" },
  { key: "steamDryers",    machine: "steamDryer",   kind: "outputs" },
  { key: "synthesizers",   machine: "synthesizer",  kind: "outputs" },
  { key: "snowmakers",     machine: "snowmaker",    kind: "outputs" },
  { key: "shakers",        machine: "shaker",       kind: "shaker" },
  { key: "kineticPresses", machine: "kineticPress", kind: "press" },
  { key: "growers",        machine: "planterBox",   kind: "grower" }
];
const originals = new Map(); // "machine:input" -> { original, written }

const copyOutputs = (list) => (list || []).map(o => ({ elementType: o.elementType, chance: o.chance }));

function boostOutputs(list, boost) {
  const out = copyOutputs(list);
  let total = 0;
  for (const o of out) total += o.chance;
  if (total <= 0 || total >= 1 || boost <= 0) return out;
  const target = Math.min(1, total + (1 - total) * boost);
  const factor = target / total;
  for (const o of out) o.chance = Math.min(1, o.chance * factor);
  // keep the total at or under 1, which the engine checks
  let sum = 0;
  for (const o of out) sum += o.chance;
  if (sum > 1) for (const o of out) o.chance = o.chance / sum;
  return out;
}

// Builds a definition in the exact field order the engine stores, so the JSON compare works.
function cloneRecipe(kind, r) {
  switch (kind) {
    case "outputs": return { input: r.input, outputs: copyOutputs(r.outputs) };
    case "shaker":  return { input: r.input, outputsAbove: copyOutputs(r.outputsAbove), outputsBelow: copyOutputs(r.outputsBelow) };
    case "press":   return { input: r.input, minimumDownwardVelocity: r.minimumDownwardVelocity, outputs: copyOutputs(r.outputs) };
    case "grower":  return { input: r.input, output: r.output, chance: r.chance };
  }
  return null;
}

function boostRecipe(kind, orig, boost) {
  const d = cloneRecipe(kind, orig);
  if (boost <= 0) return d;
  switch (kind) {
    case "outputs":
    case "press":   d.outputs = boostOutputs(orig.outputs, boost); break;
    case "shaker":  d.outputsAbove = boostOutputs(orig.outputsAbove, boost);
                    d.outputsBelow = boostOutputs(orig.outputsBelow, boost); break;
    case "grower":  d.chance = Math.min(1, orig.chance + (1 - orig.chance) * boost); break;
  }
  return d;
}

function applyRecipeYield() {
  const boost = getNumber("recipeYieldBoostPercent", 0, 0, 100) / 100;
  const recipes = engineState && engineState.sandkit && engineState.sandkit.mods && engineState.sandkit.mods.recipes;
  if (!recipes) { debug("recipe tables not found yet"); return; }
  let changed = 0;
  for (const t of TABLES) {
    const list = recipes[t.key];
    if (!Array.isArray(list)) continue;
    // copy first: register() replaces entries in this same array
    const snapshot = list.slice();
    for (const r of snapshot) {
      if (!r) continue;
      const key = t.machine + ":" + r.input;
      const current = JSON.stringify(cloneRecipe(t.kind, r));
      let entry = originals.get(key);
      if (!entry || entry.written !== current) {
        // first time we see it, or the game or another mod replaced it: treat it as the new original
        entry = { original: cloneRecipe(t.kind, r), written: current };
        originals.set(key, entry);
      }
      const def = boostRecipe(t.kind, entry.original, boost);
      const next = JSON.stringify(def);
      if (next === current) continue;
      try {
        engineApi.structures.recipes.register(engineState, t.machine, def);
        entry.written = next;
        changed++;
      } catch (err) {
        console.error(TAG, "recipe update failed for", key, err);
      }
    }
  }
  console.log(TAG, "recipe yield boost", Math.round(boost * 100) + "%,", changed, "recipes updated");
}

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------
function applyAll(force) {
  applyProcessors(force);
  applyRecipeYield();
}

applyProcessors(true); // on script load
api.events.on("game:ready", () => applyAll(true)); // after a save loads

if (typeof api.settings.onChange === "function") {
  api.settings.onChange(() => applyAll(false));
} else {
  // older builds: poll cheaply each frame
  let lastBoost = null;
  api.events.on("frame:update", () => {
    applyProcessors(false);
    const b = api.settings.get("recipeYieldBoostPercent");
    if (b !== lastBoost) { lastBoost = b; applyRecipeYield(); }
  });
}
