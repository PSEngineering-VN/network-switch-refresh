# Handover — network-switch-refresh

## What this is

A lab web app for switch-refresh engagements. You paste a customer's switch config; the app detects the vendor and model, parses every port into one vendor-neutral model, maps the ports onto a replacement switch in an editable grid, and generates a paste-ready config for the new switch plus an as-built `.xlsx`.

- Local folder: `~/Development/projects/network-refresh/` (named differently from the repo)
- Repo: `PSEngineering-VN/network-switch-refresh` (private), branch `main`, HEAD `28c6075` at the start of this session, not yet committed
- Stack: Node 22 + Express 4, plain HTML/CSS/JS frontend, `exceljs`. 851 tests (`npm test`).
- **Live:** ps-tools LXC `10.254.90.13`, port **8084**, at `http://switch-refresh.arctiq.lab`, with a card on `pstools.arctiq.lab`.
- **Deploy:** `cd /opt/network-switch-refresh && git pull && cd /opt/ps-tools-frontend && docker compose up -d --build network-switch-refresh`. The service block lives in `ps-tools-frontend/docker-compose.yml`. Don't run the app repo's own compose file on the LXC: both use the same container name.

## Next feature (goal of the next session): finish N→M — generate/export + UI

Design is settled (see `PRD.md` §6) and the backend planner is built and tested. What's left is wiring it to output and to a UI. Everything below is single-switch still:
- **UI state:** `public/js/app.js` holds one source and one target in `state`: `state.raw`, `state.source`, `state.target`, `state.targetModel`, `state.members`. The four steps (Import → Review → Map → Output) assume one of each. Not touched yet.
- **API:** `/api/parse` is still one source at a time (call it once per pasted config; it already works fine for that — no change needed there). `/api/generate` and `/api/export/xlsx` still take exactly one `target` — they need to be called once per planned target, or get a multi-target variant.
- **`src/lib/plan.js` (`planConversion`) is built**: takes `sources: [{name, config}]` and `targets: [{hostname, modelId, members}]`, returns `{targets: [{spec, target, warnings, unmappedSource}], warnings, unmappedSource}`. It merges sources (VLAN union, LAG renumbering, first-source-wins on hostname/gateway/STP/domain, all warned), then fills every target's ports in one pass across all of them in source order — so 1 source → 2 targets spills from target 1 into target 2, and 2 sources → 1 target appends the second source's ports after the first's, both using `mapping.js`'s access/uplink-aware fill. Each physical port carries `sourceSwitch`. `POST /api/plan` exposes it; see `test/plan.test.js` for the 1:1 / 2→1 / 1→2 / overflow cases it's checked against.
- **Known shortcoming in the planner (new, not yet fixed):** a LAG or SVI whose member ports land on more than one target is placed on whichever target holds the most of them, with a warning — it is never split or duplicated across targets. Decide with the user whether that's acceptable before relying on it for a real LAG-heavy consolidation.
- **Known shortcoming (new):** only hostname/default gateway/STP mode/domain are checked for cross-source conflicts. NTP/DNS/syslog server lists are *not* unioned — the merged config silently keeps only the first source's lists. Confirm whether these should be unioned too; if so, extend the `fields` loop in `plan.js`'s `mergeSources` (list fields need different handling than the scalar fields it currently covers).

### Next steps, in order
1. `server.js`: a way to get every target's generated config out of one `/api/plan` result — either loop `/api/generate` per target client-side, or add a server-side zip endpoint (`archiver` or similar; not a current dependency).
2. `src/lib/xlsx.js`: extend `buildWorkbook` for N sources/M targets — a Before/After tab per switch (not just one pair) and a source-switch column in Port Mapping. Check `test/xlsx.test.js` for the current single-pair contract before changing it.
3. `public/js/app.js` + `index.html`: multi-paste/upload (repeatable Import rows), a target-list builder (hostname/model/members per row, add/remove), and a grid with a source-switch column plus a target selector when there's more than one target. The single-switch path should stay a thin special case (1 source, 1 target) of the same UI, not a second code path.
4. Run `npm test`, check the UI in headless Chrome, commit, deploy.

## What got done two sessions ago (multi-vendor build + lab deploy)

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
| `src/lib/mapping.js` | `mapConfig`: one source onto one target build. Exports `byPosition`/`digits`/`carryOver`/`blankPort` too, reused by `plan.js` |
| `src/lib/plan.js` | `planConversion`: N sources → M targets. Merges sources (VLAN union, LAG renumber, conflict warnings), fills all targets' ports in one pass |
| `src/lib/catalog.js` | Target models; spreads in `src/vendors/*/models.js` |
| `src/lib/xlsx.js` | As-built workbook; table names must not look like cell references |
| `src/vendors/index.js` | Vendor registry plus detection scoring (`VENDOR_IDS`) |
| `src/vendors/<id>/` | Per-vendor detect, parse, generate (Aruba and Extreme each cover two dialects) |
| `server.js` | API and secret redaction; `/api/generate` sets the `.csv` filename for Meraki |
| `public/js/app.js` | Four-step UI; single-switch `state` is the main thing to restructure |
| `public/index.html` | Markup, including the Known limitations dialog |
| `test/matrix.test.js` | Every sample against every model, round trip. Run after any parser, generator or mapping change |
| `test/plan.test.js` | N→M planner: 1:1, 2→1 consolidation, 1→2 expansion, overflow |
| `README.md` | Known limitations (keep in sync with the popup) |
| `~/Development/projects/ps-tools-frontend/` | Lab stack compose file and landing page |
