# QA findings: root causes + fix plan

Source: `issues/issues.md` (build c200eff). Root causes below are from reading
the code just now, not from re-running the app against every sample — marked
`(confirmed)` where I traced the exact line, `(likely)` where the mechanism
fits but I didn't load the specific sample through the parser.

## Batch 1 — high severity

**SR-01 hostname never carried over (confirmed)**
`addTarget()` in `app.js` defaults `t.hostname = switch-N` (non-empty). In
`plan.js`, `target.hostname = r.spec.hostname || merged.hostname` — since the
UI never sends an empty string, the placeholder always wins and the "keep
first source hostname" merge logic can never fire.
Fix: default new targets to `hostname: ''`, show `switch-N` only as a
placeholder (`placeholder="switch-${n} (auto)"`), and use the plan result's
`target.hostname` (not `spec.hostname`) for tab labels so an auto-filled name
displays correctly once computed.

**SR-02 ae0 → Port-Channel0/channel-group 0 (confirmed, partially not-a-bug)**
Juniper `ae0` parses to `iface.lag = "0"`, which Arista/Cisco pass straight
through (`channel-group 0`, `Port-Channel0`) — both vendors require LAG IDs
≥ 1. The "no trunk allowed VLANs" half of this report is **not a bug**:
Juniper's `vlan members all` parses to `allowedVlans: 'all'`, and the
generator correctly omits the `switchport trunk allowed vlan` line because
EOS already defaults to allow-all — intentional, not missing output.
Fix: when assigning/passing through LAG IDs, remap source LAG id `0` → `1`
(or renumber all source LAG ids to a dense 1-based range) at the point
`plan.js`/`mapConfig` carries them to the target — vendor-agnostic, so it
also covers the "Unverified: Cisco/Aruba CX/Comware" question in one fix.

**SR-03 mapping/output panels go stale (confirmed by design, needs state tracking)**
Nothing invalidates `state.plan` or `state.generated` when sources/targets
change after a build. Fix: add a `state.planStale` flag, set it `true` on any
source/target edit after `state.plan` exists, and have `renderMapTable`/the
output panel show a "rebuild needed" banner (and disable Generate) until
Build mapping runs again. Cheapest correct fix; a full auto-rebuild is more
risk for little benefit.

**SR-04 stack-member port collision in source dropdown (confirmed)**
`srcOptions()` keys each option as `${s.name}|${i.name}` and matching code
elsewhere resolves ports the same way. If two stack members produce
interfaces with the same `i.name` (Meraki stack parser doesn't prefix the
member into the name), the keys collide and the first match always wins —
explaining both the duplicate option values and the desk-203/desk-201
description mismatch.
Fix: key by array index within the source's interface list
(`${s.name}|${idx}`) instead of by name, since index is always unique per
source; keep the human-readable name only as the label. Needs matching
updates everywhere a `sourceSwitch|sourceName` key is parsed back (check
`plan.js`/mapping apply code too — will audit while fixing).

## Batch 2 — medium severity, mapping/output correctness

- **SR-08** vendor-override mismatch fails silently: `vendorOverride` read
  from the DOM at Analyze time is never written to `s.vendorOverride`, so
  the next `renderSources()` rebuilds the `<select>` from state and it
  snaps back to Auto-detect — masking that an override was even attempted.
  Fix: persist `s.vendorOverride = vendorOverride` right after reading it,
  and surface a toast/inline warning when confidence is 0% or port count is
  0 ("this vendor doesn't match the pasted config").
- **SR-05** EXOS edge ports classified as trunk with native 10/voice 20 —
  need to read `src/vendors/extreme/parse.js`'s port-classification branch;
  likely defaulting to trunk mode when it should detect access+voice from
  EXOS `configure vlan ... add port ... untagged` + voice VLAN config.
- **SR-06** Extreme output rewrites STP mode (`rapid-pvst`→`dot1d`) and VLAN
  names (`AP-MGMT`→`AP_MGMT`) — the STP rewrite is a likely real bug (should
  map rapid-pvst → EXOS's rstp-mode equivalent, not dot1d); VLAN name
  underscore substitution matches Arista's existing behavior
  (`name.replace(/\s+/g,'_')`) and may be intentional EXOS naming-charset
  sanitization — confirm against EXOS vlan-name rules before changing.
- **SR-07** Meraki stack-link-a migrated as trunk/allow-all with an odd name
  — stack-link ports probably shouldn't be migrated as normal data ports at
  all; need to detect and exclude/flag them in the Meraki parser.
- **SR-09** sample-dropdown type-ahead race — likely a `change` fired for an
  in-progress fetch while a second keystroke starts another; fix by
  tracking a request token/AbortController per source card so only the
  latest sample load applies.
- **SR-10** stale analysis badge after text edit — add an `input` listener
  on `.src-raw` that clears `s.detection`/badge (or marks it stale) the
  moment the textarea changes, independent of Analyze.
- **SR-11** Meraki LAG count 0 while a port shows "LAG 2" — summary/count
  code likely counts distinct `lag` kind interfaces rather than physical
  ports' `lag` references; needs a look at the summary-card tally in
  `app.js` vs. Meraki parser's LAG interface emission.
- **SR-12** Aruba CX target drops DHCP snooping trust on LAG/member ports —
  check `src/vendors/aruba/generate.js` l2-lines equivalent; likely the
  trust flag is only emitted for physical, non-LAG interfaces (mirrors the
  `!isLag` guards seen in Arista's generator).
- **SR-13** empty target: no warning, unused ports not shut down — add a
  plan-level warning when a target has zero configured ports, and make
  "unused" physical ports with `enabled:false` by default (mirroring what
  other vendors' generators already do for unused ports) so they go out
  administratively down rather than silently alive.
- **SR-14** stack members of 0 accepted — `tgt-members` *change* handler
  already guards (`+value || 1`), so this needs re-verification against the
  live input event path (e.g. does blur fire `change` reliably cross
  browser) before changing anything; add belt-and-suspenders clamping in
  `catalog.expandPorts` regardless, since that's the one place member count
  actually matters.

## Batch 3 — low severity / polish (SR-15, SR-16, SR-17, UX-01)

Straightforward, low-risk, mostly cosmetic — batch together at the end:
- SR-15 assorted output-fidelity nits (Dell speed string, VOSS STP mode,
  Mist syslog, Meraki DHCP/IGMP "off" guessing, false-positive IGMP-on,
  Aruba CX `no shutdown`/`vsf member 1` noise, Comware `undo shutdown` on
  unused 10G, AOS-S bare port numbers).
- SR-16 reorder Cisco/Arista trunk lines after `switchport mode trunk`.
- SR-17 "Meraki Meraki-MS" duplicated vendor name in Before heading.
- UX-01 bundle: button feedback on Copy/Download, one summary note instead
  of one per unmapped port, Known-limitations modal Close button position,
  button-row reflow during "Checking…", toast duration, step-pill
  navigation, scroll-to-next-section on Continue/Build mapping, port-count
  mismatch between summary and table, After-heading wrap, ports-table
  column clipping, trim the ~144k-character mapping page, reset Output
  pane scroll position per generation.

## Not yet tested (from issues.md) — verify once Batch 1–2 fixes land

Downloaded file contents, EXOS→Aruba CX generated output, SR-02 on other
targets, Aruba CX/Fortinet as sources, FortiLink/Mist into non-Cisco
targets, one-source-to-many-targets + undersized multi-source merge, and
whether SR-10 affects Continue.

## Proposed order

1. Batch 1 (4 high-severity, all confirmed root causes) — implement + test
   now.
2. Batch 2, confirming each root cause against its sample before changing
   code (several are "likely" not "confirmed").
3. Batch 3 last, as a single pass since none are interdependent.

Want me to start on Batch 1 now, or go through all three batches in one
pass?
