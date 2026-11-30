# Directed Lighting — sizzle reel design

Written from the seat of a lead lighting developer pitching a lighting kit to a VP of Development
(and, through the same cut, to the independent three.js developer who will actually install it).

## Intent

A new reel, not a re-cut of `media/directed-lighting-features-*.mp4` (24 s, six features, static
before/after values). This one:

- leads with the effects that wow, and shows **lighting changing on screen**: settings moving from Off to
  On, time and weather rolling, looks morphing, rather than a tour of the demo sets;
- **lists every feature**, using the kit's own graphics menu (`SETTINGS` in `src/quality.js`, 29 rows in
  7 groups) as the visual language, so the viewer sees an options screen they could ship to players;
- ends on the business case: drop-in, reversible, scalable, MIT.

Destinations: YouTube (master), X (cutdown), GitHub README (short loop).

## Audiences and what wows each

| | VP of Development | Independent three.js developer |
|---|---|---|
| Watches | first 10–30 s, often muted, often on a phone | the whole thing if hooked, then the README |
| Wowed by | "that looks shipped", hardware scaling, low integration risk, no rewrite of existing content | "I can have *that* in my game this week", a real options menu for free, free/MIT |
| Needs proof of | quality tiers on one frame; drop-in on someone else's scene; reversible; diagnostics for QA | how many lines; works with plain `MeshStandardMaterial` / GLB content; WebGPU three.js r187 |
| Turned off by | tech-demo vibe, unverifiable perf claims, jargon walls | jargon walls, paid-looking polish with no install path, effects that only work in the demo sets |

## Constraints found while scouting

- **Pipeline-shape settings rebuild the render graph** (page reload). On video they are shown as a
  **wipe between two renders of the identical frame**. The capture runs the demo on a virtual clock with
  seeded `Math.random`; two loads produce byte-identical frames (verified), so wipes are exact.
- **Live settings** (hour, weather, wind, storm, look themes, exposure, grade) are animated in-engine
  with no reload: those shots are genuinely continuous.
- **Ultra is broken on layered-material scenes:** Ultra's 3 sun cascades push `sanctuary-stone`
  (fog monolith) to 17 fragment samplers (limit 16) and its pipeline fails validation. The reel never
  shows a broken frame: Ultra-class plates use 2 cascades and are labelled by what they are, and the
  quality-tier shot uses a scene that validates at Ultra. Reported to the user as a library bug.
- **A setting can be invisible in a given shot** (volumetric fog Off vs On in daylight fog monolith was
  pixel-identical). Every wipe is measured: mean absolute difference must clear a threshold or the shot is
  re-blocked.
- **No fabricated numbers.** No fps claims: headless capture timing is not game perf.
- **No music** is generated (licensing/credits). Social autoplay is muted, so the reel is text-led and
  reads without sound; a silent master is delivered and audio is offered as a follow-up.

## Approaches considered

1. **Screen-record the demo with the F2 panel** (real UI, real time). Honest but jittery, UI is a dev
   panel, reloads show as loading screens. Rejected: not AAA.
2. **Deterministic plates + a compositor** (chosen). Plates rendered frame by frame on a virtual clock at
   1920×1080/60; a separate HTML-canvas compositor draws wipes, the menu overlay and type, also frame by
   frame; ffmpeg encodes. Exact wipes, broadcast-clean type, repeatable re-shoots of single shots.
3. **ffmpeg-only compositing** (drawtext/overlay). Deterministic but typography and animated menu UI are
   crude. Rejected.

## Draft v1 (before critique)

Title card → five scenes in order (fog, cathedral, alley, gallery, field), each with three setting wipes →
quality tiers → feature list → URL. ~110 s.

## Critique pass 1 — the VP

- v1 opens on a title card and then on the scene with the least game-like look. A VP gives it two
  seconds. **Change:** open on the most game-like frame (neon alley, night, wet) with something happening
  in the first second (storm rolling in, lightning).
- v1 is organised by demo scene, which is exactly the "tech demo tour" the brief rejects. **Change:**
  organise by what a player would see changing: *Live lighting* → *The graphics menu* → *Built to ship*.
- The business case appears only at the very end. **Change:** the title card carries the value line
  ("AAA lighting for three.js games"); live shots carry a corner tag "LIVE · NO RELOAD"; the X cut ends on
  the drop-in shot, not on a feature.
- Risk questions (does it break my game?) are unanswered. **Change:** add the drop-in shot: a plain
  three.js game scene, kit off → kit on, with the two-line integration on screen and the words
  "reversible: `rig.setEnabled(false)` gives the scene back".

## Critique pass 2 — the indie developer

- "Will my game look like this, or only these sets?" **Change:** the drop-in shot uses
  `demo/dropin.html` precisely because it is plain `MeshStandardMaterial` boxes, i.e. *their* content.
- They do not know what "SSGI · denoised" means. **Change:** every label has a plain-language name
  ("Global illumination") with the technique as a small subtitle ("Screen-space GI · denoised").
- "Do my players get a settings screen?" **Change:** the menu overlay is the narrative device, and the
  end card is the full 29-row options screen: "29 settings. One table. Your options menu."
- Install path must be unmissable: end card shows `npm i directed-lighting`, three.js r187 · WebGPU · MIT,
  and the GitHub URL for ≥ 5 s.

## Critique pass 3 — lighting-lead craft

- **Each feature gets the shot where it matters**, not the next shot in a list: GI where coloured
  surfaces bounce (gallery, knots on white plinths); AO where geometry creases (cathedral columns);
  reflections on wet ground at night (alley); god rays with the sun low behind occluders (cathedral);
  depth of field on a close subject with a far bright background (alley storefront); anti-aliasing on thin
  bright edges (alley neon tubes); parallax on a grazing floor.
- **Every wipe is measured** before it ships; a wipe the eye cannot read is cut or re-blocked.
- **Cinematography:** slow motivated camera moves (dolly / arc, ≤ 0.5 m/s), longer lens (FOV 28–38°) to
  compress and hide the flat infinite floor, dusk and night to let practical lights carry the frame.
  Never a static frame for more than a held title.
- **Wipe language:** one consistent vertical wipe line (2 px, soft glow), "OFF" / "ON" (or the option
  names) pinned top-left / top-right; the menu row in the lower-left flips its value as the line crosses
  centre. Consistency reads as authority.
- **Type:** one family (SF Pro Display / SF Mono for code), white at 92 %, small caps for group names, no
  gradients or neon on the type; title-safe margins; nothing under 30 px at 1080p so it survives a phone.
- **Honesty:** labels match what is toggled; screen-space effects are never called ray traced; the path
  tracer is labelled "reference".

## Critique pass 4 — platforms and pacing

- **First 1.5 s carry the whole hook** for muted autoplay: motion + light change immediately; no black
  lead-in longer than 0.5 s.
- **Monotony:** twelve identical wipes in a row is a slideshow. **Change:** vary wipe duration (2.5–5 s by
  how much there is to see), alternate wipe direction with camera direction, and break the run after the
  fifth wipe with a 3 s pure-beauty "breather" (no overlay).
- **The long tail** of minor settings (shadow map size, texture size, anisotropy, lamp pool size, sky
  specular, dust, clouds…) is not worth a shot each: they go into a fast menu-ticker over one beauty shot,
  each row flipping in rhythm. Every row still appears on screen.
- **Lengths:** YouTube master ≈ 100 s, 1920×1080, 60 fps. X cut ≈ 45 s, 1920×1080, 60 fps. GitHub loop
  ≈ 20 s, 1280×720, 30 fps, ≤ 8 MB, also as an animated WebP poster.
- **Thumbnail:** a frame from the alley storm with the title.

## Final shot list (v5)

Timings are targets for the master; ± 1 s per shot is the builder's call.

### I. Hook — 0:00–0:10
1. **Storm over the alley** (neon-alley, 00:30, closeup → vista dolly, FOV 34). Dry → storm: wetness ramps,
   rain streaks, lightning at 2.4 s floods the alley. Title rides in on the flash: *Directed Lighting*,
   sub: *AAA lighting for three.js games · WebGPU*.

### II. Live lighting — 0:10–0:32 ("LIVE · NO RELOAD" tag)
2. **Time of day** (fog-monolith, slow arc): 16:30 → 00:40 in 7 s; sun sets behind the gate, halo and
   braziers take over, stars come out. Slider: *Time of day*.
3. **Weather + wind** (field-glb, low grass): clear → haze, wind 0.3 → 1.6, grass goes from breathing to
   gale. Sliders: *Weather*, *Wind*.
4. **Look themes** (cathedral nave, slow push): Golden Hour → Noir Chiaroscuro → Bioluminescent Twilight,
   blended continuously. Slider: *Look* with a ticker naming 12 themes.

### III. The graphics menu — 0:32–1:18 (wipes, ordered by wow)
5. **Reference path tracer** (gallery, static, 4 s): raster | path-traced reference split, line drifts.
6. **Global illumination** (gallery SSS trio): Off → Screen-space GI · denoised.
7. **Volumetric god rays** (cathedral, low sun): Off → Shadow-map raymarched.
8. **Reflections** (alley puddle, wet): Off → Stochastic GGX SSR + planar.
9. **Hybrid BVH ray tracing** (field / gallery): Off → RT shadows + RTAO.
10. **Breather** (alley vista, 3 s, no overlay).
11. **Ambient occlusion** (cathedral columns): Off → GTAO full · temporal.
12. **Contact shadows + cascades** (field plinth, grazing): Off/One map → Full res / Two cascades.
13. **Bloom + lens flare** (fog-monolith halo, night).
14. **Depth of field** (alley storefront).
15. **Anti-aliasing** (alley neon, 2× punch-in): None → Temporal upscale (TAAU).
16. **Film stack** (alley): motion blur, film grain, chromatic aberration, flipped in sequence.
17. **Menu ticker** over a beauty arc: every remaining row flips value in rhythm.

### IV. Built to ship — 1:18–1:36
18. **Quality tiers** (one frame, four vertical bands): Low · Medium · High · Ultra, with render scale.
19. **Drop-in** (`dropin.html`): plain game scene, kit off → on; code card:
    `const rig = createDirectedLighting(renderer, scene, camera);` and "Reversible. Coexists with your
    materials. `rig.check()` tells you what to fix."
20. **Diagnostics** (gallery): lit → false colour → PBR validator, 3 s.

### V. End card — 1:36–1:44
21. The full options screen (29 rows, 7 groups) over a dimmed hero plate; `npm i directed-lighting`,
    three.js r187 · WebGPU · MIT, github.com/directed-games/directed-lighting.

## Coverage — every `SETTINGS` row

| Group | Rows | Where |
|---|---|---|
| Shadows | shadow map size, cascades, distance, contact | 12 (cascades, contact), 17 (map size, distance) |
| Lighting | AO, BVH ray tracing, SSGI, VXGI, point-light pool, sky specular | 11, 9, 6, 17 (VXGI, pool, sky specular) |
| Reflections | planar, SSR | 8 |
| Atmosphere | height fog, volumetric fog, god rays, dust, clouds | 2 (fog), 7, 17 (volumetric fog, dust, clouds) |
| Post effects | AA, bloom, lens flare, DOF, chromatic aberration, motion blur, grain | 15, 13, 14, 16 |
| Textures and shaders | anisotropy, texture size, parallax, tiling break | 17 |
| Detail | wind | 3 |

Not in the menu but shown: daylight cycle, weather, storm, look themes, path-traced reference,
diagnostics, drop-in rig.

## Build

- `tools/reel/lib.mjs` — virtual clock, seeded random, page driver, canvas grab.
- `tools/reel/shots.mjs` — one entry per shot: scene, query per side (A/B), camera path, per-frame live
  drivers, overlay script.
- `tools/reel/capture.mjs` — renders plates per shot/side to `out/reel/plates/<shot>/<side>/%05d.jpg`;
  `--only <shot>` re-shoots one shot.
- `tools/reel/compose.html` + `compose.mjs` — canvas compositor: wipe, menu overlay, type, transitions.
- `tools/reel/encode.mjs` — ffmpeg: master, X cut, GitHub loop, WebP poster, thumbnail.
- Review: contact sheets per shot + wipe difference metric; re-shoot what fails.

## What blocking and measurement changed (as built)

Every wipe was measured (`tools/reel/find.mjs`, `tools/reel/diff.mjs`: mean absolute luma difference
between sides, plus an amplified difference map) before it was allowed into the cut.

| Feature | Measured A/B | Decision |
|---|---|---|
| Path tracer, drop-in, bloom + flare | 68 / 86 / 22 | Standalone wipes, early |
| Planar + SSR reflections (low camera, wet alley) | 4.1 | Standalone wipe |
| Depth of field with a 1.6 m focal range | 3.5 | Standalone wipe (preset range of 10 m barely blurs) |
| Anti-aliasing | 1.4 (edges only) | Wipe with a 2× punch-in |
| SSGI, GTAO, contact, shadow map/cascades, god rays individually | 0.2–5.6 | Too subtle alone: shown together as one "Lighting + shadows" wipe (6.1), every flipped row listed on screen |
| Hybrid BVH ray tracing | 0.01–0.02 in every scene | **Not shown** in this cut. Fixed since (kit fixes, 2026-11-30): its context was overwritten by GTAO and contact shadows; it now measures 3.7 on the gallery at High |
| Voxel GI (VXGI) 128³ | 44–59 | **Not shown** in this cut. Fixed since: the composite lacked the Lambert 1/π; the frame is now 1.11× the frame without it on the gallery (was 1.29×) |
| God rays, shadow-map raymarched | — | **Not shown** in this cut (TSL error `blendNode.sample is not a function`, black frame). Fixed since: rewired to the r187 blur and blend helpers; differs from off by 8.7 in the cathedral with a single-map sun |
| Ultra on fog-monolith | — | 17 samplers > 16: tiers shot uses the neon alley, which validates at every preset. Fixed since: the layered material stacks its two layers into arrays and Ultra validates |

The three features not shown still appear on the end-card options screen, because they are rows in the
menu; they are reported to the user as bugs to fix before publishing.

Other changes: the alley's chrome drone (now named `alley-drone`) is hidden where it passes the lens;
looks morph through four art styles (golden hour, noir, anime cel, bioluminescent); diagnostics show lit →
ARRI false colour → normals (the albedo view renders node materials incorrectly).

## Left to the builder

Exact camera paths and hours per shot (chosen from scouting), wipe timings within a shot, per-shot
exposure trims, and which remaining-rows plate the ticker plays over.

## Reshoot around The Room (2026-11-30)

The shot list above is the first cut. The reel was reshot with The Room's god rays as the hook;
`tools/reel/shots.mjs` and `CUTS` in `tools/reel/timeline.mjs` are the current list.

- **Hook (The Room, three shots, cross-dissolved):** `shaft` — 15:30 → 17:18 from the door side, the beam
  swinging through the dust with the mullion shadows in the air, title in the lower third; `sunset` —
  16:39 → 17:19 straight at the window; `nightfall` — 18:06 → 21:30, desk lamp, oil flame and moonlight.
  The Room's stock cameras see the beam side-on; these look toward the window, where the shaft reads.
- **God rays** run at strength 0.85 in these shots (the scene's default is 0.5; same live uniform).
- **Bounce** is re-baked every 3 frames while the hour moves; the demo's scheduler re-bakes every 2 s,
  which shows as steps at reel speed.
- `nightfall` starts after sundown: the sun-to-moon handover is a one-frame switch when the sun crosses
  the horizon (about 17:55 in The Room).
- **Then the other sets:** storm (alley), time of day (fog monolith), weather (field), looks (gallery).
- **Menu wipes** open with a god rays / volumetric fog / dust wipe in The Room (the row the first cut
  could not show). The lighting-stack wipe is close on The Room's desk (measured 5.05; cascades moved to
  the ticker, since a cascaded sun cannot drive the raymarched shafts). The breather is gone.
- **End card** plays over the window at 17:18 and shows `npm i github:directed-games/directed-lighting`:
  the package is not on the npm registry yet.
- Capture runs its own Vite server with no file watcher (an edit to `demo/` reloaded the pages mid-shot).
- Lengths: master 2:04, X 1:02, GitHub 0:32.
