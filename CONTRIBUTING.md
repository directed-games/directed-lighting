# Contributing to directed-lighting

Thanks for helping make this kit better. Bug reports, fixes, new lighting features, and better demo scenes are all welcome.

## Before you start

- For anything larger than a small fix, open an issue first so we can agree on the approach.
- The kit targets Three.js r187 with the WebGPU renderer (`three/webgpu` + `three/tsl`). Changes need to keep working there.
- Read `AGENTS.md` for project structure, code style, and conventions such as the shared uniform context and the 16-sampler budget.

## Development

```sh
npm ci
npm run dev    # interactive demo at http://127.0.0.1:8785/
npm test       # unit tests (no GPU needed)
```

Changes to shaders, materials, lights, the rig, or the post pipeline also need the render tests, which load every demo scene and the drop-in test scene (`demo/dropin.html`) in Chrome with WebGPU and fail on any console error:

```sh
npm run test:render
```

`playwright-core` is a dev dependency, so `npm ci` installs it; the tests drive your installed Google Chrome, which needs WebGPU. Add a case when you add a scene or a new pipeline branch.

## Pull requests

- Keep each pull request focused on one change.
- Add or update tests for behavior you change.
- New public exports also need entries in `src/index.js` and `types/index.d.ts`.
- Describe what you changed and how you checked it. For visual changes, include before and after screenshots.

## License

By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE).
