# Handover — network-switch-refresh

## What this is

A lab web app for switch-refresh engagements. You paste a customer's switch config; the app detects the vendor and model, parses every port into one vendor-neutral model, maps the ports onto a replacement switch in an editable grid, and generates a paste-ready config for the new switch plus an as-built `.xlsx`.

- Local folder: `~/Development/projects/network-refresh/` (named differently from the repo)
- Repo: `PSEngineering-VN/network-switch-refresh` (private), branch `main`, HEAD `2b2f3d3`, clean working tree
- Stack: Node 22 + Express 4, plain HTML/CSS/JS frontend, `exceljs`. 847 tests (`npm test`).
- **Live:** ps-tools LXC `10.254.90.13`, port **8084**, at `http://switch-refresh.arctiq.lab`, with a card on `pstools.arctiq.lab`.
- **Deploy:** `cd /opt/network-switch-refresh && git pull && cd /opt/ps-tools-frontend && docker compose up -d --build network-switch-refresh`. The service block lives in `ps-tools-frontend/docker-compose.yml`. Don't run the app repo's own compose file on the LXC: both use the same container name.

## Next feature (the goal of the next session): multi-switch, N→M conversion

The user wants to paste or upload **several** switch configs at once and convert them into a new infrastructure with the **same number, fewer (consolidate) or more (expand)** switches.

How the code works today (everything is single-switch):
- **UI state:** `public/js/app.js` holds one source and one target in `state`: `state.raw`, `state.source`, `state.target`, `state.targetModel`, `state.members`. The four steps (Import → Review → Map → Output) assume one of each.
- **API:** `server.js` `/api/parse` takes one `text`. `/api/map` takes `{source, targetModel, members}`. `/api/generate` and `/api/export/xlsx` take one `target`.
- **Mapping:** `src/lib/mapping.js` `mapConfig(source, modelId, members)` lays one source's physical ports onto one target build. It fills access ports in order, then uplinks, with configured uplinks taking uplink slots before blank ones. Overflow spills into the other port type, then becomes a warning. It also copies LAGs/SVIs and calls `withReferencedVlans`.
- **Stacks already exist inside one switch:** `position.member` and `catalog.expandPorts(id, members)`. A stack is one config, though, while N→M means separate configs or hostnames.

Design questions to settle with the user **before building**. Ask; don't guess.
1. **Target unit:** is a target "switch" a standalone box with its own config, or can consolidation target one stack, which already works via `members`?
2. **Assignment:** auto-pack ports by order, with manual reassignment in the grid (the current UX)? Or does the user assign whole source switches or port ranges to targets?
3. **Merge conflicts when consolidating:** the same VLAN ID with different names; hostname, management IP, SVIs and default gateway differing per source; LAG IDs colliding (Po1 on two sources); conflicting global settings (STP mode, NTP, DNS). The likely approach is to union VLANs, renumber LAGs, and warn on conflicts, but confirm.
4. **Expansion:** split by port order, by VLAN or role, or by uplinks? How are uplinks and LAGs to the core duplicated per target?
5. **Mixed vendors in one batch:** each paste is detected on its own; can targets be mixed-vendor?
6. **Outputs:** one config per target plus one combined as-built? A zip download? The as-built needs Before/After tabs per switch, and the Port Mapping tab needs a source-switch column.

Suggested shape: keep `mapConfig` as the per-target worker. Add a planner layer, for example `src/lib/plan.js`, that turns N parsed sources plus M target specs `{hostname, modelId, members}` into M "virtual sources" (a merged or split `SwitchConfig` for each target), then calls `mapConfig` once per target. That reuses every generator unchanged. Each port needs a `sourceSwitch` tag (hostname or index) next to the existing `sourceName`, so the grid and as-built can show where it came from.

## What got done in the last session

1. **Deployed** the app to the lab (port moved 8082 → 8084, since 8082/8083 are used by buildsheet and syslog-hub). Updated the `ps-tools-frontend` landing page: Arctic theme, live cards that open in a new tab, RS/UC/SEC/OPS tags, and a Syslog Hub card.
2. **Six vendors added**, for 9 in total: Arista EOS; Juniper (Junos brace and `set` formats in, Mist template JSON in, `set` out); Meraki (Dashboard switch-ports CSV in and out); Dell OS10; HPE Comware 7; Extreme EXOS and VOSS. Each lives in `src/vendors/<id>/`, and its target models are in `src/vendors/<id>/models.js`, spread into `src/lib/catalog.js`. 25 target models in total.
3. **Cross-vendor bugs fixed** (each produced a wrong config):
   - Configured uplinks now claim uplink slots before blank breakout lanes (`mapping.js`).
   - The AOS-CX parser keys interfaces by `kind:name`; `lag 10` and `vlan 10` used to merge.
   - `withReferencedVlans` (`model.js`) declares VLANs that ports use but the source never defined. Junos, EXOS and OS10 commits need them declared.
   - Comware LACP was parsed as static.
   - The Dell generator never created VLANs; on OS10 a VLAN only exists once its `interface vlanN` does.
   - EXOS LAG master must be a member port.
4. **UI:** a "Known limitations" popup (`<dialog>` in `public/index.html`), uploads now accept `.csv` and `.json`, and the header says "9 vendors".
5. **As-built xlsx repair prompt fixed:** tables were named `T1`…`T7`, which Excel reads as cell references. They're now `PortTable_N`, and `test/xlsx.test.js` guards against regressions.

## Key decisions (don't relitigate)

- **One canonical model** (`src/model.js`) is the contract: parsers emit `SwitchConfig`, generators consume it. SVIs are `kind:'svi'`, `accessVlan` = id. LAGs are `kind:'lag'`, `lag` = `name` = id string. Physical ports carry `position {member,module,port}` and `uplink`.
- **Credentials are skipped in parsers**, never put into `unparsed`. `server.js` `redact` doesn't catch `secret sha512 <hash>` or SNMP `auth md5 <key>`, so parser-side skipping is the real safeguard.
- **Meraki = CSV** (user's choice), not API JSON. Output is the same CSV plus a `#` notes section after a blank line. **Mist JSON is input only.**
- **Agents build vendors in isolation:** each writes only `src/vendors/<id>/`, its sample and its test, and the main session wires up the shared files. That avoided edit collisions.

## Gotchas

- **Customer data:** the user pasted a real Arista config (`sw-drchr-01`, with hashes). It was used only in the session scratchpad. Never commit real configs; samples in `samples/configs/` are synthetic. A sample's filename prefix must be a vendor key in `test/matrix.test.js` `PREFIX`, or the test throws.
- **The matrix test runs every sample against every model** (about 420 cases). Its checks deliberately skip LAG members' VLANs (members inherit from the LAG on most targets), compare `accessVlan ?? nativeVlan` (FortiSwitch shows voice ports as native plus tagged), and don't require VLAN carry-over on Meraki targets (the CSV can't hold unused VLANs).
- **Auto mode:** `curl`, `ssh` and `rm -rf` are denied. Hit the API with `node -e "fetch(...)"`, and the user runs the LXC steps. Headless Chrome for UI checks: Playwright's Chromium at `~/Library/Caches/ms-playwright/chromium-1234/` with `puppeteer-core` installed in the scratchpad.
- **`gh` has two accounts:** `PSEngineering-VN` must be active for pushes (check `gh auth status`).
- **Subagent reports overstated:** they called real bugs "pre-existing" or "TODO". Always verify their output with the full matrix.

## Unverified items (also in README and the in-app popup)

- Meraki CSV column names have never been checked against a real Dashboard export.
- Mist LAG field names are a guess.
- Port layouts not checked against a datasheet: HPE 5140, Extreme 5420F (Switch Engine), 5420M, 5520-48T-8XE.
- No Dell OS10 PoE access model.
- Not carried over: MLAG, vPC, VLT, SPB and Virtual Chassis settings.

## Next steps

1. Go through design questions 1–6 above with the user, then write the plan (consider updating `PRD.md`).
2. Backend: add a planner, `src/lib/plan.js`, with tests for 1:1, 2→1 consolidation (VLAN union, LAG renumbering, conflict warnings) and 1→2 expansion. Add a `sourceSwitch` field to ports.
3. API: `/api/parse` accepts multiple texts, or the client calls it per config. Add `/api/plan`. `/api/generate` returns one config per target, or a zip.
4. UI: multiple paste and upload areas (multi-file input), a target-list builder (hostname/model/members per row), and a grid with a source-switch column and a target selector.
5. As-built: a Before/After tab per switch, and a source-switch column in Port Mapping.
6. Run `npm test`, check the UI in headless Chrome, commit, and deploy.

## File map

| File | Why it matters |
|---|---|
| `src/model.js` | Canonical model, VLAN list helpers, `withReferencedVlans` |
| `src/lib/mapping.js` | `mapConfig`: one source onto one target build. The planner will call it per target |
| `src/lib/catalog.js` | Target models; spreads in `src/vendors/*/models.js` |
| `src/lib/xlsx.js` | As-built workbook; table names must not look like cell references |
| `src/vendors/index.js` | Vendor registry plus detection scoring (`VENDOR_IDS`) |
| `src/vendors/<id>/` | Per-vendor detect, parse, generate (Aruba and Extreme each cover two dialects) |
| `server.js` | API and secret redaction; `/api/generate` sets the `.csv` filename for Meraki |
| `public/js/app.js` | Four-step UI; single-switch `state` is the main thing to restructure |
| `public/index.html` | Markup, including the Known limitations dialog |
| `test/matrix.test.js` | Every sample against every model, round trip. Run after any parser, generator or mapping change |
| `README.md` | Known limitations (keep in sync with the popup) |
| `~/Development/projects/ps-tools-frontend/` | Lab stack compose file and landing page |
