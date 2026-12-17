# Network Switch Refresh

Lab web app for switch refresh engagements. Paste a customer's existing switch
config (Cisco, Fortinet, or Aruba), and it:

1. Detects vendor, OS, model, and stack size, and shows the evidence it used.
2. Parses every port: mode, access/voice/native/allowed VLANs, LAG membership,
   speed/duplex, DHCP snooping trust, IGMP snooping, edge/BPDU guard, PoE, shutdown.
3. Maps those ports onto a replacement switch you pick (any of the three
   vendors), in an editable grid where you can reassign ports and change any setting.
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
docker compose up -d --build     # publishes 8082 -> 3000
```

Then add a proxy host on the nginx LXC (for example `switch-refresh.arctiq.lab`
→ `10.254.90.13:8082`) and turn on the card in `ps-tools-frontend/frontend/index.html`.

## Layout

| Path | Purpose |
|---|---|
| `src/model.js` | Vendor-neutral switch model that all parsers emit and all generators consume |
| `src/vendors/<vendor>/` | Detect, parse, and generate for Cisco, Fortinet, and Aruba |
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
- Timezones only carry over when the target syntax can express them. Otherwise the output says to set them manually.
- Generated configs are a starting point. Always review before applying.

## Adding a replacement model

Add an entry to `MODELS` in `src/lib/catalog.js` with its port naming. The
generator for that vendor picks it up automatically.
