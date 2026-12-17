# Network Switch Refresh

Lab web app for switch refresh engagements. Paste a customer's existing switch
config (Cisco, Fortinet, Aruba, Arista, Juniper/Mist, Meraki, Dell OS10, HPE Comware, or Extreme EXOS/VOSS), and it:

1. Detects vendor, OS, model, and stack size, and shows the evidence it used.
2. Parses every port: mode, access/voice/native/allowed VLANs, LAG membership,
   speed/duplex, DHCP snooping trust, IGMP snooping, edge/BPDU guard, PoE, shutdown.
3. Maps those ports onto a replacement switch you pick (any of the
   supported vendors), in an editable grid where you can reassign ports and change any setting.
4. Generates a paste-ready config for the new switch, plus an as-built `.xlsx`
   in the `Switch-Tabs-Template` format (Summary, Before, After, Port Mapping tabs).

## Run locally

```bash
npm install
npm start            # http://localhost:3000
npm test
```

Use **Load sample** on the import screen to try the bundled synthetic configs
in `samples/configs/`.

## Deploy on the lab server (ps-tools LXC)

Same pattern as the other lab apps (see `ps-tools-frontend/SETUP.md`). One difference:
this app has a Node backend, so the container runs Node on port 3000 instead of a static nginx.

```bash
cd /opt
git clone https://github.com/PSEngineering-VN/network-switch-refresh.git
cd network-switch-refresh
docker compose up -d --build     # publishes 8084 -> 3000
```

Then add a proxy host on the nginx LXC (for example `switch-refresh.arctiq.lab`
→ `10.254.90.13:8084`) and turn on the card in `ps-tools-frontend/frontend/index.html`.

## Layout

| Path | Purpose |
|---|---|
| `src/model.js` | Vendor-neutral switch model that all parsers emit and all generators consume |
| `src/vendors/<vendor>/` | Detect, parse, and generate per vendor; `models.js` (newer vendors) holds that vendor's target models |
| `src/lib/catalog.js` | Replacement hardware models and their port names |
| `src/lib/mapping.js` | Source → target port mapping |
| `src/lib/xlsx.js` | As-built workbook export |
| `public/` | UI (Arctic theme, `docs/arctic-theme.md`) |
| `samples/configs/` | Synthetic sample configs (no customer data) |

## Known limitations

- Port-level lines the parser recognizes but can't express in another vendor (`extra`) are kept for review but not re-emitted.
- Cisco `interface range` blocks are reported as unparsed. NX-OS is detected but vPC isn't carried over.
- FortiGate FortiLink: only the first managed switch is parsed. Its VLAN interfaces are firewall gateways and are not copied to the new switch.
- FortiSwitch has no voice-VLAN or per-port IGMP keyword. Voice is added as a tagged VLAN, with a comment.
- AOS-CX has no access-port voice VLAN: voice ports become native data VLAN plus tagged voice VLAN.
- AOS-S has no routed ports. Routed source ports are flagged with a `; NOTE` line.
- Arista MLAG, Dell VLT, Extreme VOSS fabric (SPB/ISIS) and Juniper VC/Mist extras are reported as unparsed, not carried over.
- Meraki is a Dashboard switch-ports CSV (no CLI). Output is the same CSV plus a `#` notes section for SVIs/routed ports/globals. Column names are unvalidated against a real export; Switch/Port/Name/Type/VLAN/Voice VLAN/Allowed VLANs/RSTP/STP guard are the most reliable, the rest best-guess.
- Mist JSON is input only; Juniper output is Junos `set` format. Mist LAG field names are best-guess.
- Meraki CSV has no VLAN names and can't hold VLANs no port uses; unused VLANs from the source are dropped on a Meraki target.
- Unverified target port layouts: HPE 5140, Extreme 5420F (Switch Engine) / 5420M / 5520-48T-8XE. Check the datasheet before quoting.
- Dell targets are data-center models only (S4148T-ON, S5248F-ON); no OS10 PoE access model yet.
- Extreme EXOS/VOSS build the port list only from ports the config mentions, so unreferenced front-panel ports don't appear in the source grid.
- Comware LAGs without `link-aggregation mode dynamic` are treated as static.
- VLANs that ports use but the source never declares are created automatically on the target (unnamed).
- Timezones only carry over when the target syntax can express them. Otherwise the output says to set them manually.
- Generated configs are a starting point. Always review before applying.
- N-to-M (multi-switch) conversion: a LAG or VLAN interface whose member ports land on more than one target is placed on whichever target holds the most of them, with a warning — never split or duplicated. Only hostname/default gateway/STP mode/domain are checked for conflicts across sources; NTP/DNS/syslog lists are not unioned (the first source's lists are kept). "Download all configs" is one browser download per target, not a zip. The as-built's Before tab represents every source combined, not one real device.
- "Detect multiple switches in this paste" (`src/lib/split.js`) is a heuristic, not a parser: it splits on an explicit separator line, or on more than one hostname/sysname line. It can over-split a single device whose own dump happens to repeat a hostname-like line, and it won't split two devices that never set a hostname. Always review the resulting source cards.

## Adding a replacement model

Add an entry to `MODELS` in `src/lib/catalog.js` with its port naming. The
generator for that vendor picks it up automatically.
