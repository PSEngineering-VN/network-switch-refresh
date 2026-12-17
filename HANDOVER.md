# Handover — network-switch-refresh

## What this is

A lab web app for switch-refresh engagements. You paste a customer's switch config; the app detects the vendor and model, parses every port into one vendor-neutral model, maps the ports onto a replacement switch in an editable grid, and generates a paste-ready config for the new switch plus an as-built `.xlsx`.

- Local folder: `~/Development/projects/network-refresh/` (named differently from the repo)
- Repo: `PSEngineering-VN/network-switch-refresh` (private), branch `main`, HEAD `339933e` at the start of this session, not yet committed
- Stack: Node 22 + Express 4, plain HTML/CSS/JS frontend, `exceljs`. 856 tests (`npm test`).
- **Live:** ps-tools LXC `10.254.90.13`, port **8084**, at `http://switch-refresh.arctiq.lab`, with a card on `pstools.arctiq.lab`.
- **Deploy:** `cd /opt/network-switch-refresh && git pull && cd /opt/ps-tools-frontend && docker compose up -d --build network-switch-refresh`. The service block lives in `ps-tools-frontend/docker-compose.yml`. Don't run the app repo's own compose file on the LXC: both use the same container name.

## Next feature (goal of the next session): zip download + multi-switch as-built

The planner, API and UI for N-to-M are built end-to-end and verified in headless Chrome (full flow: paste/upload several sources, add several target rows, build the mapping, edit per target, generate, download; plus the paste-splitting shortcut below). What's left is polish, not a missing capability:

1. **"Download all configs" has no zip** — it fires one browser download per target 150ms apart (see `downloadAllCfgBtn` in `app.js`). Works, but add a server-side zip endpoint (`archiver` or similar; not a current dependency) if the user wants one file instead of N.
2. **`src/lib/xlsx.js`'s as-built is still one source/one target per call.** The Output step now calls `/api/export/xlsx` once per target, with `source` set to `state.plan.merged` (every source's ports, tagged, unioned) — so today's single Before/After tab pair shows the *combined* sources as "Before" against one target as "After", not a tab per real source switch. `mappingSheet`'s "Source Interface" column shows the original port name but not which switch it came from (`sourceSwitch` isn't in the sheet yet). Extend `buildWorkbook` for a Before tab per actual source switch and a source-switch column in Port Mapping — check `test/xlsx.test.js`'s single-pair assertions (cell `B2`, sheet names) before changing shape, since adding a column shifts every column reference in that test.
3. **Known shortcoming in the planner (unchanged):** a LAG or SVI whose member ports land on more than one target is placed on whichever target holds the most of them, with a warning — never split or duplicated. Confirm that's acceptable before a real LAG-heavy consolidation.
4. **Known shortcoming (unchanged):** only hostname/default gateway/STP mode/domain are checked for cross-source conflicts on consolidation. NTP/DNS/syslog server lists are *not* unioned — the merged config silently keeps only the first source's lists. `plan.js`'s `mergeSources` `fields` loop only handles scalar fields; list fields need separate handling if the user wants them unioned too.
5. **Known shortcoming (new) in `src/lib/split.js`'s "Detect multiple switches in this paste":** it's a heuristic (hard separator line, or a repeated hostname/sysname/host-name line), not a parser. It can over-split one real device whose own dump happens to show a hostname line twice (an as-found sample, `comware-5130-irf-sample.txt`, does exactly this — two `display curr` dumps with an old and new `sysname` concatenated — which is why `test/split.test.js` doesn't use that fixture for its 3-way split case), and it won't split two devices that never set a hostname at all. The resulting source cards are always left for the user to review/rename/edit before analyzing — never auto-analyzed.
6. **Version indicator deploy gotcha, fixed but worth re-verifying once:** `.dockerignore` originally excluded `.git` outright, breaking the lab build (`COPY .git ./.git`: "not found"). Fixed by removing that line (see its comment — the gitinfo stage never ships `.git` into the final image). Confirmed locally with a clean `docker build` + running container reporting the real commit via `/api/version`, but double-check the actual lab rebuild shows the right commit too.
7. **Static assets are now served with `Cache-Control: no-cache`** (see `server.js`), specifically because a stale cached `app.js` paired with a freshly deployed `index.html` (different element IDs) fails silently — no console error, nothing happens on click. That's one explanation for a "button does nothing" report right after a deploy; a hard refresh (and this header) rules it out.
8. **Real bug found and fixed: "Build mapping" never unhid its own panel.** `mapBtn`'s click handler set `$('mapBody').hidden = false` (a `<div>` inside the section) but never `$('p-map').hidden = false` on the outer `<section id="p-map" hidden>` — the one panel transition in `app.js` that didn't, where `p-review`/`p-targets`/`p-output` all correctly unhide their own section. Since `.panel[hidden] { display: none; }`, the whole section stayed collapsed to zero height no matter what its children's `hidden` state was: `/api/plan` returned 200 every time, the grid fully rendered, nothing in the DOM was actually broken — it just lived inside a `display: none` ancestor. A full-page screenshot (not just DevTools Network/Console) was what finally showed it: the footer sat directly below the targets panel, with the whole mapping section taking no space at all.
   - **This also means my own earlier headless-Chrome verification of this exact feature was wrong.** It asserted `$eval('#mapBody', el => !el.hidden)` was `true` and treated that as "it's visible" — but a hidden *ancestor* makes a non-hidden child invisible too, and checking an element's own `hidden` attribute never catches that. Checking actual rendered visibility (`getBoundingClientRect` with nonzero height, or `offsetParent !== null`) on the outermost container being shown is the real assertion; next time, test that, not just the attribute on whichever element the code happens to set.
   - Fixed by also setting `$('p-map').hidden = false` and scrolling to `#p-map` instead of `#mapBody`. Also added `console.error(err)` next to every remaining `toast(err.message)` catch block, so a thrown error is visible in Console for more than the 2.2s a toast lasts.

### What got built this session (N-to-M UI + version tag)
- **Version/build indicator:** `Dockerfile` gained a `gitinfo` build stage that captures `git rev-parse --short HEAD` and a build timestamp into `COMMIT`/`BUILT_AT` files baked into the image (no `.git` shipped in the final image). `GET /api/version` serves `{version, commit, builtAt}` (falls back to `commit: "dev"` locally, where those files don't exist). Shown in the page footer — after a deploy, refresh and check the commit hash matches what you pushed.
- **`public/js/app.js` and `index.html` rewritten** for N sources / M targets instead of exactly one of each:
  - Step 1 (Import): a card per source switch (name, paste/upload/sample/vendor override, its own Analyze button and status pill), "+ Add another source switch".
  - Step 2 (Review): a tab per analyzed source, same per-port detail view as before, just scoped to the active tab.
  - New step between Review and Map: a target-switch builder — one row per destination (hostname, vendor, model, stack members), "+ Add another target switch". Any count on either side works: fewer targets than sources consolidates, more expands, equal counts map switch-to-switch 1:1.
  - "Build mapping" calls the new `POST /api/plan` (not `/api/map`) with every source and every target spec.
  - Step 3 (Map): a tab per target; the grid's source-port dropdown now lists every port from every source, labeled `<switch name> / <port>`, so a port can be reassigned across switches, not just within one. Global toggles (DHCP/IGMP/STP/hostname) are edited per active target.
  - Step 4 (Output): "Generate configuration(s)" calls `/api/generate` once per target; output has a tab per target, plus "Download all configs" and a per-target as-built download.
  - `test/plan.test.js` already covered the backend; this session's verification was a headless-Chrome script driving the real page (see Gotchas) rather than a new automated frontend test suite — there isn't one in this repo yet.
- **Real bug found and fixed during that verification:** loading a sample or uploading a file into a source card updated the visible `<textarea>` directly but never wrote `state.sources[i].raw`; adding a second source then called `renderSources()`, which rebuilds the whole list from `state` and silently wiped the first source's pasted/loaded text. Fixed by writing `state` in both the sample-select and file-upload handlers (`public/js/app.js`).
- **`src/lib/plan.js`:** `planConversion` now also returns `merged` (every source's ports, unioned and tagged) alongside `targets`, so the UI has something to show as "Before" for an as-built when there's more than one real source.
- **"Detect multiple switches in this paste" (`src/lib/split.js`, `POST /api/split`):** a source card's text doesn't have to be exactly one switch. The button splits on an explicit separator line (dashes/equals/hashes/asterisks repeated, a form feed, or a repeated "Building configuration..." banner) if there is one, else on more than one hostname/sysname/host-name line across the vendors this app supports; one source card becomes N, named from the detected hostnames, left for the user to review before analyzing each. See `test/split.test.js`.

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
- **Auto mode:** `curl`, `ssh` and `rm -rf` are denied. Hit the API with `node -e "fetch(...)"`, and the user runs the LXC steps. Headless Chrome for UI checks: `puppeteer-core` installed in the scratchpad (`npm install puppeteer-core` there — it's not in the repo's own `node_modules`), pointed at the arm64 build Playwright already cached: `~/Library/Caches/ms-playwright/chromium-1234/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing` (not `chrome-mac/Chromium.app` — that path doesn't exist on this machine). When a click target was just re-rendered (any `render*()` call rebuilds that section's DOM from `innerHTML`), a previously-grabbed element handle goes stale — re-query by selector or index inside `page.evaluate` right before clicking, don't hold a handle across an `await`.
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
| `src/lib/split.js` | `splitConfigs`: heuristic split of one pasted blob into several switch configs, for "Detect multiple switches in this paste" |
| `src/lib/catalog.js` | Target models; spreads in `src/vendors/*/models.js` |
| `src/lib/xlsx.js` | As-built workbook; table names must not look like cell references |
| `src/vendors/index.js` | Vendor registry plus detection scoring (`VENDOR_IDS`) |
| `src/vendors/<id>/` | Per-vendor detect, parse, generate (Aruba and Extreme each cover two dialects) |
| `server.js` | API and secret redaction; `/api/plan` for N-to-M; `/api/version` (reads `COMMIT`/`BUILT_AT`, baked in by `Dockerfile`'s `gitinfo` stage); `/api/generate` sets the `.csv` filename for Meraki |
| `public/js/app.js` | N-sources/M-targets UI: `state.sources[]`, `state.targets[]`, `state.plan` (from `/api/plan`), `state.activeTarget`/`activeReview` select which tab is shown |
| `public/index.html` | Markup: per-source import cards, target builder, per-target map/output tabs, Known limitations dialog (now documents N-to-M caveats too) |
| `Dockerfile` | `gitinfo` build stage captures the commit/build time for `/api/version`; needs `.git` present in the build context (it is, on the LXC, after `git pull`) |
| `test/matrix.test.js` | Every sample against every model, round trip. Run after any parser, generator or mapping change |
| `test/plan.test.js` | N→M planner: 1:1, 2→1 consolidation, 1→2 expansion, overflow |
| `test/split.test.js` | Paste-splitting heuristic: single config untouched, separator line, repeated hostname lines across vendors |
| `README.md` | Known limitations (keep in sync with the popup) |
| `~/Development/projects/ps-tools-frontend/` | Lab stack compose file and landing page |
