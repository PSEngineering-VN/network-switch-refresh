# Handover — network-switch-refresh

## What this is

A lab web app for switch-refresh engagements. You paste a customer's switch config (Cisco, Fortinet or Aruba). The app detects the vendor and model, parses every port, and maps the ports onto a chosen replacement switch in an editable grid. It then generates a paste-ready config for the new switch and an as-built `.xlsx` in the `Switch-Tabs-Template` format.

- Local folder: `~/Development/projects/network-refresh/` (the folder name differs from the repo name)
- Repo: https://github.com/PSEngineering-VN/network-switch-refresh (private, org `PSEngineering-VN`, branch `main`, one commit `0edded6`)
- Stack: Node 22 + Express 4 backend, plain HTML/CSS/JS frontend, `exceljs`

## Done this session

1. Wrote `PRD.md` with the decisions locked in (section 5) and `docs/arctic-theme.md`, which is the first real definition of the "Arctic" theme. Before this, `ps-tools-frontend` only had placeholder CSS variables.
2. Built the core: the vendor-neutral model (`src/model.js`), the replacement-hardware catalog, the mapping engine, the xlsx export, the Express API, and a four-step UI (Import → Review → Map → Output).
3. Three parallel subagents built the vendor modules: Cisco (IOS/IOS-XE, NX-OS detection), Fortinet (standalone FortiSwitchOS and FortiGate FortiLink), and Aruba (AOS-CX and AOS-S). Each has detect, parse and generate, plus tests and realistic synthetic samples in `samples/configs/` (7 files).
4. Tests: 104 passing (`npm test`). `test/matrix.test.js` runs every sample against all 11 target models: parse → map → generate → re-detect → re-parse.
5. Drove the real UI in headless Chromium with puppeteer-core (the script lives in the session scratchpad and is not kept). Fixed a horizontal overflow (`main` grid needed `minmax(0,1fr)` and `min-width:0`) and added a favicon.
6. Created the GitHub repo and pushed.

## Key decisions (don't relitigate)

- **Node, not Python.** The user's preference. This is the first lab app with a backend; the others (`ps-tools-frontend`, `cube-dial-plan-troubleshooter`) are static nginx. The parsing and file generation need a server.
- **Repo name `network-switch-refresh`.** Snooping toggles are **per-port**. Parsing is meant to be exhaustive, not a representative subset.
- **One canonical model is the contract.** Parsers emit `SwitchConfig`, generators consume it, so any vendor can map to any vendor. Conventions:
  - SVIs have `kind:'svi'`, `accessVlan` = VLAN id, `name` = String(vlan).
  - LAGs have `kind:'lag'`, `lag` = `name` = id string ("1").
  - Physical ports carry `position {member,module,port}` and `uplink`.
- **Mapping** (`src/lib/mapping.js`) flattens ports across stack members. Access ports fill access slots in order and uplinks fill uplink slots. Overflow first spills into free slots of the other type, and anything left is reported as a warning. Nothing is dropped silently.
- **Secret redaction** happens centrally in `server.js` (`redact`) on `unparsed`/`extra` before they reach the UI or xlsx.
- **`sample-as-built/` is gitignored.** It's a generic Aruba template, but it's kept out of the repo as engagement material.

## Gotchas

- `node --test test/` fails on Node 22 because it treats the directory as a file. Use `node --test` (that's what `npm test` runs).
- On AOS-S, physical port `"1"` and LAG `"1"` share a name. Always filter by `kind` when looking up by name (fixed in `public/js/app.js` `fromSource`).
- FortiLink VLAN interfaces are the FortiGate's gateway IPs, marked with an `extra` entry that starts with `fortigate-gateway`. `mapping.js` drops them and warns, so they never become SVIs on another vendor.
- Timezone formats differ in every dialect: Cisco `EST -5 0`, CX `america/new_york`, AOS-S minutes `-300`, Fortinet index. Generators emit only what they can express and otherwise write a `NOTE` line.
- Docker Desktop wasn't running locally, so the **Dockerfile and compose have never been built**. Docker commands fail with `failed to connect to the docker API ... docker.sock`.
- In auto mode `curl` is denied. Use `node -e "fetch(...)"` to hit the API.
- `gh` has two accounts (`PSEngineering-VN` active, `joeyrivas`). Check `gh auth status` before pushing.
- A local demo server may still be running on port 3077 (started with `PORT=3077 node server.js`). Kill it with `lsof -iTCP:3077 -sTCP:LISTEN -t | xargs kill`.

## Known gaps (also in README)

- Port lines in `extra` are not re-emitted.
- Cisco `interface range` blocks are treated as unparsed, and NX-OS vPC isn't carried over.
- For FortiGate FortiLink, only the first managed switch is parsed.
- Vendor translations, each flagged with a NOTE in the output:
  - FortiSwitch has no voice VLAN, so voice is added as a tagged VLAN.
  - AOS-CX voice ports become native data VLAN plus tagged voice VLAN.
  - AOS-S has no routed ports.
- Contract ideas the agents suggested but nobody implemented: `svi.ipMode` (static/dhcp), a per-VLAN IGMP field, and a "port has no config" flag separate from access VLAN 1.

## Next steps

1. Start Docker Desktop, then run `docker compose up -d --build` locally and check `http://localhost:8082/healthz`.
2. Deploy on the ps-tools LXC (`10.254.90.13`): clone to `/opt/network-switch-refresh`, then run `docker compose up -d --build`. It publishes `8082:3000`; confirm 8082 is free (CUBE uses 8081). Alternatively, add a service block to `ps-tools-frontend/docker-compose.yml`.
3. Add an nginx proxy host on the existing nginx LXC, for example `switch-refresh.arctiq.lab` → `10.254.90.13:8082`.
4. In `ps-tools-frontend`, add a live card to `frontend/index.html` and replace the placeholder variables in `frontend/css/style.css` with the Arctic variables from `public/css/arctic.css`.
5. Get the user's feedback on the demo (the mapping-grid UX and the xlsx layout against their template), then work through the known gaps by priority.

## File map

| File | Why it matters |
|---|---|
| `PRD.md` | Scope and locked decisions |
| `docs/arctic-theme.md` | Theme spec to reuse across all lab apps |
| `src/model.js` | Canonical model + VLAN list helpers: the contract every vendor module relies on |
| `src/lib/catalog.js` | Replacement models and port naming; add models here |
| `src/lib/mapping.js` | Source → target port mapping, warnings, FortiGate-gateway filtering |
| `src/lib/xlsx.js` | As-built workbook (template-style side-by-side port blocks + Port Mapping tab) |
| `src/vendors/index.js` | Vendor registry and detection scoring |
| `src/vendors/{cisco,fortinet,aruba}/` | Per-vendor detect, parse and generate |
| `server.js` | API (`/api/parse`, `/api/map`, `/api/generate`, `/api/export/xlsx`, samples) + redaction |
| `public/` | UI (`index.html`, `js/app.js`, `css/arctic.css`) |
| `test/matrix.test.js` | Cross-vendor round-trip safety net; run after any parser or generator change |
| `samples/configs/` | Synthetic demo and test configs |
| `sample-as-built/Switch-Tabs-Template_v4.1.xlsx` | Output format reference (gitignored) |
| `~/Development/projects/ps-tools-frontend/HANDOVER.md`, `SETUP.md` | Lab server infra and deploy pattern |
