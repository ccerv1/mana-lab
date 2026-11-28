# Distribution, data safety and releases (Phase 6)

## Installers

`pnpm package` builds installers for the current OS into `apps/desktop/release/`:

| OS | Files |
|---|---|
| macOS | `.dmg` and `.zip` (Apple silicon or Intel, matching the build machine) |
| Windows | NSIS installer `.exe` and `.zip` |
| Linux | `.AppImage` and `.tar.gz` |

`pnpm package:dir` builds an unpacked app instead (used by the packaged-app test).

Each build carries `resources/engine/`:

* `mana-lab-bridge.jar` and the subset of Forge's `res/` used by rules, AI and decks (about 67 MB);
* `jre/`, a private Java runtime linked with `jlink` from the build machine's JDK (17 or newer),
  containing only the modules the bridge uses (`JRE_MODULES` in `scripts/stage-engine.ts`, from
  `jdeps --print-module-deps`). The app needs no Java installation;
* `forge.pin.json` and Forge's license.

Because a Java runtime is platform specific, each OS's installer is built on that OS (and each Mac
CPU on that CPU). `pnpm engine:stage --no-jre` leaves the runtime out; the app then uses
`JAVA_HOME` or the Java on the PATH (17+). **Settings → Engine** shows which Java runs the engine;
an explicit path there overrides the bundled runtime.

User data (database, logs, Forge profile folders, image cache) lives in the OS's application-data
folder and is never touched by updates or uninstalls.

## Offline use

After the first start (which builds the card catalog from Forge, about 15 s) Mana Lab works
offline. The only network access is optional Scryfall image downloads (Settings → Cards and
images), which can be switched off; cached images keep working. **Download images for my decks
and collection** fetches every printing your active decks and collection use ahead of time (one
request at a time, the same pace as on-demand downloads), so they show without a connection.

## Backup and restore

**Settings → Data**:

* **Back up database…** writes a consistent copy of the whole database (decks and every version,
  collection, experiments with every game, played games, optimizations) to a file you choose. It
  uses SQLite's `VACUUM INTO`, so it is safe while experiments run.
* **Restore from backup…** checks the file first (a readable Mana Lab database, not from a newer
  version, intact), shows what it contains and asks for confirmation. Mana Lab then stops all
  engines, moves the current database aside as `database/before-restore-<time>.sqlite` (so a
  restore can be undone), puts the backup in place and restarts. Older backups are upgraded by the
  normal migrations on start.

## Crash recovery

* Every game of an experiment or optimization is saved as it finishes. Runs that were going when
  the app stopped show as *Interrupted* and **Resume** plays only the missing games.
* Interactive games that were running are marked interrupted, never counted as losses.
* If the previous session did not quit normally (crash, power loss, force quit), Home says so and
  links to what can be resumed.
* Errors in the app's main process and renderer crashes are written to `logs/crash.log` (local
  only). A crashed window is reloaded; engine processes are separate and are replaced when they
  fail (their games are retried).

## Releases

`.github/workflows/release.yml` runs on a `v*` tag (or manually): on macOS (Apple silicon and
Intel), Windows and Linux it type-checks, runs the unit tests, builds Forge and the bridge, stages
and verifies the engine with the bundled runtime, packages, runs the packaged-app test (macOS and
Linux), and attaches the installers plus `SHA256SUMS.txt` to a **draft** GitHub release.

Signing is optional and needs the owner's certificates as repository secrets:

| Platform | Secrets |
|---|---|
| macOS (Developer ID + notarization) | `MAC_CERTIFICATE_P12` (base64), `MAC_CERTIFICATE_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID` |
| Windows (Authenticode) | `WIN_CERTIFICATE_PFX` (base64), `WIN_CERTIFICATE_PASSWORD` |

Without them the builds are unsigned. On macOS, the first launch is blocked: on macOS 15 or later
open **System Settings → Privacy & Security** and click **Open Anyway** next to the Mana Lab
message (on macOS 14 and earlier, right-click the app → **Open**). Alternatively run
`xattr -dr com.apple.quarantine "/Applications/Mana Lab.app"` once. Windows SmartScreen shows
"Windows protected your PC": **More info → Run anyway**. Signed macOS builds use the hardened runtime with the JIT entitlements Electron and the Java
runtime need (`build-resources/entitlements.mac.plist`).

## Performance

Measured on the reference container (4 vCPUs):

| What | Target (spec 21) | Measured |
|---|---|---|
| Application shell after launch | 3 s | about 0.7 s warm (first launch on a cold disk cache: about 11 s) |
| Engine ready after launch | visible readiness state | about 2.5 s warm |
| Card search | 200 ms | asserted under 200 ms in `catalog.integration.test.ts` |
| Experiment report, 10,000 games | 100 ms interactions | about 50–90 ms (was about 940 ms) |

Experiment reports read running per-card totals kept with every stored game (migration 7) and the
summary columns of `simulation_results`, instead of parsing every game's JSON; a unit test checks
that both give exactly what `@mana-lab/analytics` computes from the full results. Storing a game
costs about 1 ms, against roughly one game per second per worker.

## Accessibility

* Every screen is checked with axe-core's WCAG 2 A/AA rules in the dark and light themes
  (`e2e/a11y.e2e.ts`), and the battlefield, replay, experiment, template and optimization pages are
  checked inside their own end-to-end tests; serious or critical findings fail the build.
* Text colors meet 4.5:1 contrast on every surface; filled buttons use a darker accent
  (`--accent-solid`). Status is never shown by color alone (icon and label).
* Everything is reachable by keyboard (the game log and other scrolling regions included), and the
  battlefield has its own shortcuts (`docs/play.md`).

## Licenses

Mana Lab is GPL-3.0-or-later. Installers include Forge's GPL-3.0 license, Mana Lab's license, and
the OpenJDK runtime's own `legal/` notices (in `engine/jre/legal`). **Settings → About → Licenses
and notices** lists what the build actually contains: every npm package bundled into the app
(recorded by the build, with license texts), every Java library inside the bridge jar (from the
Maven metadata the shade plugin keeps; written by `pnpm engine:stage`), the runtime's modules, and
the Scryfall / Wizards of the Coast notes; **Save full notices as text…** exports them. Card images are not
redistributed: they are downloaded from Scryfall to each user's cache under Scryfall's terms.
Magic: The Gathering is © Wizards of the Coast.
