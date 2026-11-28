// Interactive demo & showcase controllers:
// - `createTourController`: smooth cinematic camera rail + time-of-day sweep (auto-yields to mouse)
// - `createSunScrubber`: Marmoset-style `Shift + Drag` live sun hour & tilt scrubbing
// - `createFlashlight`: toggleable handheld shadow-casting spotlight mounted to camera
// - `captureScreenshot`: one-click lossless PNG capture from a WebGPU canvas
import * as THREE from 'three/webgpu';
import { enableShadowLayer } from './shadows.js';

function easeInOutCubic(t) {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

/**
 * Smoothly glides the camera through a scene's named camera waypoints while optionally
 * sweeping time-of-day across a dramatic cinematic arc. Automatically stops on user input.
 */
export function createTourController({
  camera,
  controls,
  cameras = {},
  daylight = null,
  segmentSeconds = 5.5,
  sweepDaylight = true,
  hoursPerSecond = 0.55,
  onStateChange = null,
} = {}) {
  const waypoints = Object.values(cameras).filter((c) => c && c.pos && c.target);
  let active = false;
  let segIndex = 0;
  let segT = 0;
  const fromPos = new THREE.Vector3();
  const fromTarget = new THREE.Vector3();
  const toPos = new THREE.Vector3();
  const toTarget = new THREE.Vector3();

  function loadSegment(idx) {
    if (!waypoints.length) return;
    segIndex = idx % waypoints.length;
    const next = waypoints[(segIndex + 1) % waypoints.length];
    fromPos.copy(camera.position);
    fromTarget.copy(controls.target);
    toPos.set(...next.pos);
    toTarget.set(...next.target);
    segT = 0;
  }

  function setActive(on) {
    const next = !!on && waypoints.length > 0;
    if (next === active) return active;
    active = next;
    if (active) loadSegment(0);
    if (onStateChange) onStateChange(active);
    return active;
  }

  return {
    get active() { return active; },
    start() { return setActive(true); },
    stop() { return setActive(false); },
    toggle() { return setActive(!active); },
    update(dt = 1 / 60) {
      if (!active || !waypoints.length) return;
      const safeDt = Math.max(0, Math.min(dt, 0.1));
      segT += safeDt / Math.max(1, segmentSeconds);
      const e = easeInOutCubic(Math.min(1, segT));
      camera.position.lerpVectors(fromPos, toPos, e);
      controls.target.lerpVectors(fromTarget, toTarget, e);
      if (sweepDaylight && daylight) {
        daylight.setHour((daylight.hour + safeDt * hoursPerSecond) % 24, { refreshEnv: false });
      }
      if (segT >= 1) loadSegment(segIndex + 1);
    },
  };
}

/**
 * Marmoset-style `Shift + Drag` live sun scrubber:
 * hold Shift and drag horizontally to scrub time-of-day (sun azimuth/elevation) in real time.
 */
export function createSunScrubber({
  domElement,
  daylight,
  controls = null,
  hoursPerWidth = 14,
  onScrub = null,
} = {}) {
  let dragging = false;
  let lastX = 0;
  let lastY = 0;
  let prevControlsEnabled = true;

  const onPointerDown = (e) => {
    if (!e.shiftKey || e.button !== 0) return;
    dragging = true;
    lastX = e.clientX;
    lastY = e.clientY;
    if (controls) {
      prevControlsEnabled = controls.enabled;
      controls.enabled = false;
    }
    domElement.setPointerCapture && domElement.setPointerCapture(e.pointerId);
    e.preventDefault();
  };

  const onPointerMove = (e) => {
    if (!dragging) return;
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;
    const width = Math.max(320, domElement.clientWidth || window.innerWidth || 1280);
    const height = Math.max(240, domElement.clientHeight || window.innerHeight || 720);
    const nextHour = (daylight.hour + (dx / width) * hoursPerWidth + 24) % 24;
    if (daylight.setTilt && Math.abs(dy) > 0) {
      daylight.setTilt(daylight.tilt + (dy / height) * 2.2, { refreshEnv: false });
    }
    daylight.setHour(nextHour, { refreshEnv: false });
    if (onScrub) onScrub(nextHour);
  };

  const endDrag = (e) => {
    if (!dragging) return;
    dragging = false;
    if (controls) controls.enabled = prevControlsEnabled;
    if (domElement.releasePointerCapture && e && e.pointerId != null) {
      try { domElement.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
    }
    // Refresh sky PMREM environment cleanly once the drag settles
    daylight.setHour(daylight.hour, { refreshEnv: true });
    if (onScrub) onScrub(daylight.hour, true);
  };

  if (domElement) {
    domElement.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', endDrag);
    window.addEventListener('pointercancel', endDrag);
  }

  return {
    get dragging() { return dragging; },
    dispose() {
      if (domElement) domElement.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', endDrag);
      window.removeEventListener('pointercancel', endDrag);
    },
  };
}

/**
 * Creates a toggleable handheld flashlight / torch (`SpotLight`) mounted to the camera with
 * smooth organic aim lag so it slices dramatically through 3D volumetric fog and dark interiors.
 */
export function createFlashlight(scene, {
  colour = '#ffdfad',
  intensity = 85,
  distance = 36,
  angle = Math.PI / 5.5,
  penumbra = 0.55,
  decay = 2,
  castShadow = false,
  shadowMapSize = 1024,
  enabled = false,
} = {}) {
  const light = new THREE.SpotLight(colour, enabled ? intensity : 0, distance, angle, penumbra, decay);
  light.castShadow = !!castShadow;
  if (light.castShadow) {
    light.shadow.mapSize.set(shadowMapSize, shadowMapSize);
    light.shadow.bias = -0.0004;
    light.shadow.normalBias = 0.03;
    light.shadow.camera.near = 0.4;
    light.shadow.camera.far = distance;
    enableShadowLayer(light);
  }
  scene.add(light, light.target);

  let isEnabled = !!enabled;
  const forward = new THREE.Vector3();
  const right = new THREE.Vector3();
  const desiredPos = new THREE.Vector3();
  const desiredTarget = new THREE.Vector3();
  let initialized = false;

  return {
    light,
    get enabled() { return isEnabled; },
    setEnabled(on) {
      isEnabled = !!on;
      light.intensity = isEnabled ? intensity : 0;
    },
    toggle() {
      this.setEnabled(!isEnabled);
      return isEnabled;
    },
    update(camera, dt = 1 / 60) {
      if (!isEnabled || !camera) return;
      camera.getWorldDirection(forward);
      right.crossVectors(forward, camera.up).normalize();
      desiredPos.copy(camera.position).addScaledVector(right, 0.28).addScaledVector(camera.up, -0.18);
      desiredTarget.copy(camera.position).addScaledVector(forward, 12);
      if (!initialized) {
        light.position.copy(desiredPos);
        light.target.position.copy(desiredTarget);
        initialized = true;
      } else {
        const k = 1 - Math.exp(-Math.max(0, dt) * 14);
        light.position.lerp(desiredPos, k);
        light.target.position.lerp(desiredTarget, k);
      }
      light.target.updateMatrixWorld();
    },
    dispose() {
      scene.remove(light, light.target);
    },
  };
}

/** Captures a lossless PNG screenshot from a Three.js WebGPU renderer canvas and triggers a download. */
export function captureScreenshot(renderer, filename = `directed-lighting-${Date.now()}.png`) {
  if (!renderer || !renderer.domElement) return false;
  const url = renderer.domElement.toDataURL('image/png');
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  return true;
}
