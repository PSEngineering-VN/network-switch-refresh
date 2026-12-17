# Network Refresh — Product Requirements Document

Status: draft v1 — scaffolding phase. Build phase to run under Opus.

## 1. Problem / Goal

Field engineers get handed a customer's existing switch configuration (Cisco,
Fortinet, or Aruba) during a network refresh engagement. Today, figuring out
what hardware it is, documenting the port layout, and mapping it onto
replacement hardware is manual. This project automates that pipeline:

1. **Import** a customer switch config (raw text/CLI dump).
2. **Identify** vendor + model from the config, and extract the full port
   configuration (VLANs, trunk/access mode, allowed VLANs, DHCP snooping,
   IGMP snooping, speed/duplex, descriptions, LAG/bridge-agg membership).
3. **Map** that port layout onto a chosen replacement switch (vendor + model
   picked from a dropdown — Cisco, Fortinet, or Aruba for v1), producing a
   before/after port mapping the user can review and hand-adjust.
4. **Generate**:
   - A spreadsheet (format based on `sample-as-built/Switch-Tabs-Template_v4.1.xlsx`)
     documenting detected hardware + before/after port mapping.
   - A ready-to-apply configuration file for the replacement switch.

## 2. Scope (v1)

- Vendors: **Cisco (IOS/IOS-XE)**, **Fortinet (FortiSwitch/FortiGate CLI)**,
  **Aruba (ArubaOS-Switch / AOS-CX)**. No others for now.
- Parsing depth: **full exhaustive parsing** of each vendor's config syntax
  for switchport-relevant stanzas (not just a few representative fields).
  This is the largest piece of engineering effort in the project — treat each
  vendor parser as its own module/agent workstream.
- Source config is pasted/uploaded as text; no live device connection (no
  SSH/NETCONF/API pull from a running switch) in v1.
- Output config file is generated for download/copy — v1 does not push config
  to a device.

## 3. Three deliverables

### 3.1 Web app
- Import pane: paste or upload a config file.
- Vendor/model detection with confidence display (what matched, why).
- Parsed port table: per-interface description, mode (access/trunk),
  VLAN(s), allowed VLANs (trunk), DHCP snooping, IGMP snooping, speed/duplex,
  LAG/port-channel/bridge-agg membership.
- Target hardware dropdown (vendor + model) to map onto.
- Editable port mapping grid — before (source) / after (target) side by
  side, user can hand-adjust any mapped row before generating output.
- "Generate" action producing (a) the spreadsheet doc and (b) the target
  config file.
- Built with the **Arctic theme** (see `docs/arctic-theme.md`), the same
  visual system backported into `ps-tools-frontend`'s landing page so all
  lab apps look consistent.

### 3.2 Documentation spreadsheet
- Format derived from `sample-as-built/Switch-Tabs-Template_v4.1.xlsx`
  (one tab per switch model, columns: Interface, Description, Mode, VLANs,
  Bridge-Agg, Speed, Duplex, plus VLAN/Subnet/IP reference tabs).
- Extend that format with: detected vendor/manufacturer, detected model,
  DHCP snooping / IGMP snooping flags per port, and a before/after pair of
  tabs (source config as parsed, target config as mapped) instead of a
  single tab.

### 3.3 Config generator
- Takes the (possibly user-edited) port mapping grid and emits a valid
  config file in the target vendor's syntax: VLANs, trunk/access mode,
  allowed VLAN lists, DHCP snooping, IGMP snooping, port descriptions,
  LAG/port-channel groups.
- Output is vendor-native syntax ready to paste/apply on the real
  replacement switch.

## 4. Repo / infra plan

Follows the pattern already established by `ps-tools-frontend` /
`cube-dial-plan-troubleshooter`:

- New GitHub repo under the `PSEngineering-VN` org (not personal account):
  `network-switch-refresh`.
- Deployed as its own `docker compose` service on the existing `ps-tools`
  LXC (`10.254.90.13`), published on the next free port (`8082:80` or
  whatever is free once FW Convertor/CUBE take `8081`), proxied by the
  existing nginx LXC under its own `*.arctiq.lab` subdomain.
- Added as a service block to `ps-tools-frontend/docker-compose.yml`, and the
  landing page card flipped from "Coming soon" to live, same as the existing
  pattern documented in that repo's `SETUP.md` / `HANDOVER.md`.
- `gh` auth note from that repo's HANDOVER applies here too: confirm active
  `gh auth status` account is `PSEngineering-VN` before the first push, not
  the personal `joeyrivas` account.

## 5. Decisions (locked)

1. **Repo name**: `network-switch-refresh` (GitHub org `PSEngineering-VN`).
2. **Stack**: Node/Express backend (config parsing, port-mapping logic, xlsx
   + target-config generation) + plain HTML/CSS/JS frontend in the Arctic
   theme. Note: existing lab apps (`ps-tools-frontend`,
   `cube-dial-plan-troubleshooter`) are static HTML/nginx with no backend —
   this app is the first to need one, since exhaustive config parsing and
   file generation aren't realistically doable client-side-only. Deployed
   the same way otherwise: its own Dockerfile + compose service, proxied by
   the existing nginx LXC, same as the others.
3. **Snooping toggles**: per-port, not global-only. Matches real switch
   behavior and the original ask about enabling features on individual
   trunk ports.
4. **xlsx generation library**: `exceljs` (Node).

## 6. N-to-M multi-switch conversion (in progress)

Decisions, settled with the user:
1. **Target unit**: a target can be a stack (reuses `members`/`position.member`), not just a standalone box.
2. **Assignment**: auto-pack by port/source order, editable afterward — same UX as single-switch today, no manual whole-switch-to-target assignment step.
3. **Merge conflicts on consolidation**: union VLANs (first-seen name wins on a name conflict), auto-renumber colliding LAG IDs, first source wins on single-value global settings (hostname, default gateway, STP mode, domain). Every conflict is a warning, never silent.
4. **Expansion**: split strictly by port order; no VLAN/role-aware grouping.
5. **Mixed vendors**: a batch can mix source (and target) vendors freely.
6. **Outputs**: one generated config file per target (bundled in a zip) plus one combined as-built workbook (Before/After tabs per switch, source-switch column in Port Mapping).

Backend status: `src/lib/plan.js` (`planConversion`) and `POST /api/plan` are built and tested (`test/plan.test.js`). Still open: zip bundling for `/api/generate` across targets, the combined as-built workbook, and the whole UI (multi-paste/upload, target-list builder, grid with source-switch column). See `HANDOVER.md` for the up-to-date next-steps list and known shortcomings.

## 7. Sample data provided for this phase

- `sample-as-built/Switch-Tabs-Template_v4.1.xlsx` — real output format
  target (Aruba model tabs: 2920, 2930, 3810M, 5406, 6300, 8320, 8360).
- `samples/configs/` — representative (synthetic, non-customer) sample
  configs for Cisco, Fortinet, and Aruba to develop/test parsers against.
