# Street-to-Room Walk Benchmarks

Recorded on the repeatable sunlit-street-to-dim-room walk ([demo/walk.html](demo/walk.html), [demo/walk.js](demo/walk.js), public `directed-lighting` exports only) exercising:
- Baked diffuse bounce (`LightProbeGrid`, `6×3×6`) + artist-placed interior `LightingZone` (`envIntensity: 0.22`, warm `indirectTint`) + local PMREM/BPCEM `ReflectionProbe` (`128²`)
- GPU 256-bin pre-tonemap scene exposure metering (`createSceneExposureMeter`, `64×36` center-weighted HDR downsample, zero CPU readback during gameplay, single-frame camera-cut snap)
- Per-pass WebGPU `timestamp-query` profiling (`createGPUProfiler`) + GPU lighting budget controller (`createLightingBudget`, `budgetMs: 8.0`)

## Environment

| Property | Value |
| --- | --- |
| **Hardware** | Apple M1 Max (arm64, unified memory) |
| **OS** | macOS 27.2.1 (Darwin arm64) |
| **Browser / Backend** | Google Chrome (headless WebGPU, `timestamp-query` enabled) |
| **Three.js** | `0.187.0` (`WebGPURenderer` + TSL `RenderPipeline`) |
| **Resolution** | `1280 × 720` (`pixelRatio = 1`, `budgetMs = 8.0`) |
| **Walk Duration** | 20 warmup frames + 90 walk frames (sunlit street → doorway → dim room) |

## Quality vs. Cost Comparison (`1280 × 720`)

| Preset | Render Scale | Shadow Map / Cascades | AO / Contact | AA | p50 Frame (ms) | p90 Frame (ms) | p99 Frame (ms) | Shadow GPU (ms) | Scene GPU (ms) | AO GPU (ms) | Post GPU (ms) | Compute GPU (ms) | Budget Adjustments | Console / WebGPU Errors |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **`low`** | `0.50` | `1024` / 1 | Off | MSAA | 16.7 | 17.1 | **17.7** | 0.14 | 1.96 | 0.00 | 9.34 | 0.15 | 0 | 0 |
| **`medium`** | `0.59` | `1536` / 2 | Half 8-tap | FXAA + MSAA | 16.7 | 17.4 | **17.6** | 0.42 | 3.29 | 0.51 | 7.02 | 0.12 | 4 (`vol→0.25`, `ao→0.5`) | 0 |
| **`high`** | `0.67` | `2048` / 2 | Half 16-tap temporal | TRAA | 16.7 | 17.1 | **17.8** | 1.30 | 7.25 | 1.22 | 18.25 | 0.13 | 4 (`vol→0.25`, `ao→0.5`) | 0 |
| **`ultra`** | `1.00` | `2048` / 3 | Full 16-tap temporal | TRAA | 16.6 | 17.2 | **17.7** | 5.31 | 22.96 | 4.24 | 60.57 | 0.12 | 4 (`vol→0.25`, `ao→0.5`) | 0 |

> **Note on headless GPU timings:** Headless Chrome runs under rAF pacing (16.7 ms cadence) with software/throttled compositing overhead on post-processing passes at full `ultra` scale; notice that GPU compute metering (`ExposureMeter.Histogram` + `ExposureMeter.Adapt`) consistently holds at **0.12–0.15 ms** across all four tiers, and the lighting budget controller trims secondary passes (`volumetrics`, `ao`) independently **before** reducing primary `renderScale`.

## Verification Highlights (`tests/render/walk.test.mjs`)

1. **Local bounce & reflections (outdoor camera → indoor character + chrome prop):** Baked `LightProbeGrid` delivers warm indoor bounce onto the character's face (`R > B`, `luma > 18`), and the local `room-probe` BPCEM/PMREM reflection probe reflects warm room tones onto the polished chrome sphere while the camera remains outdoors.
2. **GPU pre-tonemap scene exposure metering:** Turning from the dark rear wall toward the sunlit window raises metered `meanLuma` and smoothly lowers exposure gain; walking outdoors adapts down within configured limits (`0.25–4.0`); triggering a hard camera cut indoors (`rig.notifyCameraCut()`) snaps adapted exposure immediately on frame 1 (`|gain - targetGain| < 0.15`).
3. **CPU-only physics spike immunity:** Injecting a synthetic **25 ms CPU-only stall** per frame pushes `p99FrameMs >= 20 ms`, while `createLightingBudget` keeps primary `renderScale` completely unchanged whenever GPU lighting time remains inside `budgetMs`.

## Reproducing

Run the automated WebGPU verification suite:

```sh
npm run test:render
```

Or open the interactive walk directly via `npm run dev` at:
`http://127.0.0.1:8785/walk.html?quality=high&walk=1&budget=8`
