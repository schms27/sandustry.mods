# Machine Overclock

Speed and reliability settings for the Smelter, Condenser and Snowmaker, plus one slider that makes every machine recipe more reliable. Every default matches vanilla, so the mod changes nothing until you move a slider.

## Try it
1. Copy this `machine-overclock` folder into `%APPDATA%\sandustry\mods\`.
2. Turn off any other mod that replaces the Smelter, Condenser or Snowmaker logic. The last one loaded wins.
3. Start a save and open the dev console (F12). You should see three lines like `[machine-overclock] registered smelter every 500 ms`, then one `recipe yield boost 0%, 0 recipes updated`.
4. Move a slider. A new "registered" line should appear straight away.

## What each setting does

| Machine | Settings | How |
|---|---|---|
| Smelter | Cycle, failure chance, lava use | Replaces the game's Smelter logic. It still takes heat from an adjacent Thermal Buffer first (10 heat), then from lava under it. |
| Condenser | Cycle, cells per cycle, ice use | Replaces the Condenser logic. Cold comes from a Thermal Buffer at -2 or colder, or Freezing Ice on top. |
| Snowmaker | Base delay | Replaces the Snowmaker logic. Still needs 4 matching cells on top and 1 energy per run. |
| All recipe machines | Recipe Yield Boost | Rewrites the recipe chances so fewer runs come up empty. At 50%, a recipe that worked 50% of the time works 75% of the time. |

Each machine has an "Overclock On" toggle. Off means the game's own logic stays. If you switch it off mid-game, restart, because the engine can't hand the vanilla logic back.

The Yield Boost also covers the Shaker, so at 100% every Wet Sand gives gold. Fun for testing, but it skips a lot of progression.

## Where the API calls come from

The calls come from reading the game itself: `resources/app.asar` in your Steam install (the mod runtime and the game's own Smelter, Condenser and Snowmaker code).

- **Confirmed in the game code:** `structures.processing.register`, `structures.recipes.getWeightedRecipe / selectWeightedOutput / register`, `heatTransfer.consumeTemperatureNear`, `elements.getElementTypeFromId`, `world.isCellEmpty`, `energy.consume`, `effects.createParticles`, `api.settings.onChange`, and the recipe tables in `sandkit.engine.state.sandkit.mods.recipes`.
- **The internal machine ids** are `smelter`, `thermofroster` (shown as "Condenser") and `snowmaker`. The engine refuses a second processor id for the same building, so these must match exactly.
- **Not confirmed:** I can't run the game here, so none of this has been tested in play. The processing logic mirrors what the game's own code does, but small timing differences are possible.

## Found along the way
- `api.thermal` **does not exist** in the current game build. The real heat calls are under `sandkit.engine.api.heatTransfer`.
- Only three vanilla machines run on a timer you can speed up. The Shaker, Steam Dryer, Synthesizer, Kinetic Press and Planter Box run inside the sand simulation, so their speed can't be changed this way. Their recipes can, which is why the yield slider exists.
