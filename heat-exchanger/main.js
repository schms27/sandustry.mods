// Heat Exchanger: a new 4x4 building that draws heat from lava below it
// and pushes it into adjacent Thermal Buffers (internal id "thermalRelay").
// It glows while it holds heat. Read README.md for which calls are confirmed.

const api = sandkit.api;
const enums = sandkit.enums;
const engineApi = sandkit.engine.api;
const engineState = sandkit.engine.state;

const TAG = "[heat-exchanger]";
const ID = "schms27-heat-exchanger";
const SPRITE = "schms27-heat-exchanger-sprite";
const SIZE = 4;               // cells
const PX_PER_CELL = 4;        // sprite pixels per cell, same as the game's 16x16 Thermal Buffer sprite
const RELAY_ID = "thermalRelay";
const RELAY_MAX = 1000;       // the game clamps Thermal Buffers to -1000..1000
const TICK_MS = 1000;         // same rate as the game's Thermal Buffer tick

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------
function getNumber(key, fallback, min, max) {
  const v = api.settings.get(key);
  if (typeof v !== "number" || !Number.isFinite(v)) return fallback;
  return Math.max(min, Math.min(max, v));
}
const intakeDepth   = () => Math.round(getNumber("intakeDepth", 4, 1, 16));
const lavaPerTick   = () => Math.round(getNumber("lavaCellsPerTick", 4, 1, 16));
const heatPerLava   = () => getNumber("heatPerLava", 50, 5, 250);
const lavaUseChance = () => getNumber("lavaUsePercent", 10, 0, 100) / 100;
const transferRate  = () => getNumber("transferPerTick", 100, 10, 1000);
const bufferCap     = () => getNumber("bufferCapacity", 500, 50, 1000);
const glowOn        = () => api.settings.get("glow") !== false;
const isDebug       = () => api.settings.get("debugLog") === true;

// ---------------------------------------------------------------------------
// Heat helpers (engine.api.heatTransfer is how the game's own buildings do it)
// ---------------------------------------------------------------------------
function getTemp(s) {
  const ht = engineApi.heatTransfer;
  if (ht && typeof ht.ensureTemperature === "function") return ht.ensureTemperature(s);
  if (!s.data) s.data = {};
  if (typeof s.data.temperature !== "number") s.data.temperature = 0;
  return s.data.temperature;
}
function addTemp(state, s, delta) {
  const ht = engineApi.heatTransfer;
  if (ht && typeof ht.addTemperature === "function") return ht.addTemperature(state, s, delta);
  s.data.temperature = getTemp(s) + delta;
  return s.data.temperature;
}

let lavaType = null;
function getLava(state) {
  if (lavaType == null) {
    try { lavaType = engineApi.elements.getElementTypeFromId(state, "lava"); } catch (e) { lavaType = null; }
    if (lavaType == null) lavaType = enums.ElementType.Lava;
  }
  return lavaType;
}

// ---------------------------------------------------------------------------
// Tick
// ---------------------------------------------------------------------------
const lavaCells = [];
const ring = [];
const seen = new Set();

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const t = arr[i]; arr[i] = arr[j]; arr[j] = t;
  }
}

// 1. Intake: the area under the building, one cell wider on each side, intakeDepth rows deep.
function drawFromLava(state, s, room) {
  const lava = getLava(state);
  const per = heatPerLava();
  let budget = Math.min(lavaPerTick(), Math.floor(room / per));
  if (budget <= 0) return 0;

  lavaCells.length = 0;
  const depth = intakeDepth();
  for (let dy = 0; dy < depth; dy++) {
    const y = s.y + SIZE + dy;
    for (let x = s.x - 1; x <= s.x + SIZE; x++) {
      if (engineApi.elements.getResolvedTypeAtPos(state, x, y) === lava) lavaCells.push({ x, y });
    }
  }
  if (lavaCells.length === 0) return 0;
  shuffle(lavaCells);

  let gained = 0;
  const useChance = lavaUseChance();
  for (let i = 0; i < lavaCells.length && budget > 0; i++, budget--) {
    const c = lavaCells[i];
    gained += per;
    if (Math.random() < useChance && engineApi.elements.getResolvedTypeAtPos(state, c.x, c.y) === lava) {
      engineApi.elements.removeAt(state, c.x, c.y);
    }
  }
  return gained;
}

// 2. Output: every Thermal Buffer touching the building's edge gets up to transferPerTick.
function feedBuffers(state, s) {
  let stored = getTemp(s);
  if (stored <= 0) return 0;

  ring.length = 0;
  for (let i = 0; i < SIZE; i++) {
    ring.push({ x: s.x + i, y: s.y - 1 });
    ring.push({ x: s.x + i, y: s.y + SIZE });
    ring.push({ x: s.x - 1, y: s.y + i });
    ring.push({ x: s.x + SIZE, y: s.y + i });
  }
  seen.clear();
  const rate = transferRate();
  let sent = 0;
  for (let i = 0; i < ring.length && stored > 0; i++) {
    const adj = engineApi.structures.getAtCell(state, ring[i].x, ring[i].y);
    if (!adj || adj.queued || adj.type !== RELAY_ID) continue;
    const key = adj.x + "," + adj.y;
    if (seen.has(key)) continue;
    seen.add(key);
    if (!engineApi.structures.processing.isEnabledAt(state, adj.x, adj.y)) continue;

    const relayTemp = getTemp(adj);
    const give = Math.min(rate, stored, RELAY_MAX - relayTemp);
    if (give <= 0) continue;
    addTemp(state, adj, give);
    stored -= give;
    sent += give;
  }
  if (sent > 0) addTemp(state, s, -sent);
  return sent;
}

// 3. Glow: a light that brightens with stored heat, plus a heat shimmer when lava is drawn.
function glow(state, s, drew) {
  if (!glowOn()) return;
  const stored = getTemp(s);
  if (stored <= 0) return;
  const frac = Math.min(1, stored / bufferCap());
  const { cellSize } = api.rendering.getGridMetrics();
  const px = (s.x + SIZE / 2) * cellSize;
  const py = (s.y + SIZE / 2) * cellSize;
  engineApi.effects.createLight(state, px, py, {
    brightness: 3 + 9 * frac,
    durationMs: TICK_MS + 200, // overlaps the next tick so the glow looks steady
    size: 15 + 20 * frac,
    color: [1, 0.25 + 0.25 * frac, 0, 1],
    unclamped: false,
    dedupKey: "heatExchanger:" + s.x + "," + s.y
  });
  if (drew > 0) {
    engineApi.effects.createEffect(state, "heatWave", px, py, { duration: 2000, maxRadius: 0.06, intensity: 0.4 });
  }
}

function processExchanger(state, s) {
  try {
    const room = bufferCap() - getTemp(s);
    const drew = room > 0 ? drawFromLava(state, s, room) : 0;
    if (drew > 0) addTemp(state, s, drew);
    const sent = feedBuffers(state, s);
    glow(state, s, drew);
    if (isDebug() && (drew || sent)) {
      console.log(TAG, "at", s.x, s.y, "drew", drew, "sent", sent, "stored", Math.round(getTemp(s)));
    }
  } catch (err) {
    console.error(TAG, "process error:", err);
  }
}

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------
const NAME = "Heat Exchanger";
const DESCRIPTION = "Draws heat from lava below it and pushes it into Thermal Buffers touching its sides.";

async function registerBuilding() {
  try {
    api.i18n.register("en", {
      "schms27HeatExchanger|name": NAME,
      "schms27HeatExchanger|description": DESCRIPTION
    });
  } catch (err) {
    console.warn(TAG, "i18n register failed, using fallback text:", err);
  }

  try {
    await api.sprites.loadFromMod(SPRITE, "assets/heat_exchanger.png");
  } catch (err) {
    console.warn(TAG, "sprite load failed:", err);
  }

  const size = { width: SIZE * PX_PER_CELL, height: SIZE * PX_PER_CELL };
  api.structures.register(
    {
      id: ID,
      nameKey: "schms27HeatExchanger|name",
      descriptionKey: "schms27HeatExchanger|description",
      name: NAME,
      description: DESCRIPTION,
      categoryKey: "thermal",
      order: 55, // next to the Thermal Buffer (50)
      alwaysUnlocked: true,
      shape: [[1, 1, 1, 1], [1, 1, 1, 1], [1, 1, 1, 1], [1, 1, 1, 1]],
      // same drag modes as the Thermal Buffer: lines either way, or a filled rectangle
      buildModes: [{ type: "line", directions: ["horizontal", "vertical"] }, { type: "rectangle" }],
      variants: [{ id: ID, angles: [0] }],
      render: {
        imageName: SPRITE,
        size,
        offset: { x: 0, y: 0 },
        ui: { imageName: SPRITE, size }
      },
      // same hover readout as the Thermal Buffer
      tooltipHover: {
        type: "custom",
        dataFieldIconValue: { field: "temperature", iconPath: "mods/thermal_icon.png", round: true }
      },
      defaultData: { temperature: 0 }
    },
    { useRawShape: true }
  );
  console.log(TAG, "building registered:", ID);
}

let activeInterval = -1;
function registerProcessing() {
  if (activeInterval === TICK_MS) return;
  try {
    engineApi.structures.processing.register(engineState, ID, {
      structureType: ID,
      intervalMs: TICK_MS,
      process: processExchanger
    });
    activeInterval = TICK_MS;
    console.log(TAG, "processing registered, every", TICK_MS, "ms");
  } catch (err) {
    console.error(TAG, "processing register failed:", err);
  }
}

function unlock() {
  try {
    const b = api.player.buildings;
    if (b.unlockById) b.unlockById(ID); else b.unlockByType(ID);
  } catch (err) {
    console.warn(TAG, "unlock failed:", err);
  }
}

try {
  await registerBuilding();
  registerProcessing();
} catch (err) {
  console.error(TAG, "init failed:", err);
}
api.events.on("game:ready", () => { activeInterval = -1; registerProcessing(); unlock(); });
