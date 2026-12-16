/* One active STL viewer per page, with demand loading and demand rendering. */
const profiles = {
  speaker: {
    material: [0x3a3a3a, .25, .5], hemi: [0xffffff, 0x8899aa, 1.1],
    key: [0xffffff, 1.6, 3, 5, 4], fill: [0xffffff, .6, -4, 2, -3],
    direction: [1.2, .8, 2.4], fit: 1.04
  },
  pizza: {
    material: [0xb5b5b5, .35, .5], hemi: [0xffffff, 0x8899aa, 1.1],
    key: [0xffffff, 1.6, 3, 5, 4], fill: [0xffffff, .6, -4, 2, -3],
    direction: [1.2, .8, 2.8], fit: 1.06
  },
  drone: {
    material: [0x858b7c, .25, .55], hemi: [0xfff3dc, 0x69513b, 2.2],
    key: [0xffffff, 3, 5, 8, 6], fill: [0xffdfac, 1.5, -5, 3, -4],
    direction: [1, .75, 1.3], fit: .95, recalculateNormals: true
  },
  skills: {
    material: [0xc4d2d6, .35, .42], hemi: [0xffffff, 0x647c85, 2.2],
    key: [0xffffff, 3, 5, 8, 6], fill: [0xc6e9ed, 1.6, -5, 3, -4],
    direction: [1, .65, 1.3], fit: 1.15, recalculateNormals: true,
    background: 0x103d4b, filmic: true
  }
};
let active = null;
let libraries;

function getLibraries() {
  if (!libraries) {
    libraries = Promise.all([
      import('three'),
      import('three/addons/controls/OrbitControls.js'),
      import('three/addons/loaders/STLLoader.js')
    ]).catch(error => {
      libraries = undefined;
      throw error;
    });
  }
  return libraries;
}

function release(session = active, message = '') {
  if (!session || active !== session) return;
  active = null;
  session.abort.abort();
  if (session.frame) cancelAnimationFrame(session.frame);
  session.resizeObserver?.disconnect();
  session.visibilityObserver?.disconnect();
  session.controls?.dispose();
  session.geometry?.dispose();
  session.material?.dispose();
  if (session.renderer) {
    const canvas = session.renderer.domElement;
    canvas.removeEventListener('webglcontextlost', session.contextLost);
    session.renderer.dispose();
    // Release the GPU context, not the source STL or preview.
    session.renderer.forceContextLoss();
    canvas.remove();
  }
  session.box.classList.remove('cad-loading', 'cad-active');
  session.box.removeAttribute('aria-busy');
  session.start.hidden = false;
  session.start.disabled = false;
  session.toolbar.hidden = true;
  session.status.textContent = message;
}

async function activate(box) {
  if (active?.box === box) return;
  release();
  const session = {
    box, abort: new AbortController(),
    start: box.querySelector('.cad-start'),
    status: box.querySelector('.cad-status'),
    toolbar: box.querySelector('.cad-toolbar'),
    frame: 0
  };
  active = session;
  session.start.hidden = true;
  session.toolbar.hidden = false;
  session.toolbar.querySelectorAll('[data-zoom]').forEach(button => button.disabled = true);
  box.classList.add('cad-loading');
  box.setAttribute('aria-busy', 'true');
  session.status.textContent = 'Loading 3D model…';

  // Cancel a download or release GPU resources when its viewer is off screen.
  if ('IntersectionObserver' in window) {
    session.visibilityObserver = new IntersectionObserver(entries => {
      if (active === session && !entries[0].isIntersecting) release(session);
    }, { threshold: 0 });
    session.visibilityObserver.observe(box);
  }

  try {
    const [[THREE, { OrbitControls }, { STLLoader }], response] = await Promise.all([
      getLibraries(),
      fetch(box.dataset.model, { signal: session.abort.signal, cache: 'default' })
    ]);
    if (active !== session) return;
    if (!response.ok) throw new Error('Model request failed: ' + response.status);
    const data = await response.arrayBuffer();
    if (active !== session) return;
    session.status.textContent = 'Preparing 3D model…';

    const profile = profiles[box.dataset.profile];
    const geometry = session.geometry = new STLLoader().parse(data);
    if (profile.recalculateNormals) geometry.computeVertexNormals();
    geometry.center();
    geometry.computeBoundingBox();
    const size = geometry.boundingBox.getSize(new THREE.Vector3());
    const largest = Math.max(size.x, size.y, size.z);
    if (!Number.isFinite(largest) || largest <= 0) throw new Error('Invalid CAD geometry');

    const [color, metalness, roughness] = profile.material;
    const material = session.material = new THREE.MeshStandardMaterial({ color, metalness, roughness });
    const mesh = new THREE.Mesh(geometry, material);
    // Preserve the original model orientation, proportions and material.
    mesh.rotation.set(...box.dataset.rotation.split(',').map(Number));
    mesh.scale.setScalar(3 / largest);
    mesh.updateMatrixWorld(true);
    const sphere = new THREE.Box3().setFromObject(mesh).getBoundingSphere(new THREE.Sphere());
    const scene = new THREE.Scene();
    if (profile.background !== undefined) scene.background = new THREE.Color(profile.background);
    scene.add(mesh, new THREE.HemisphereLight(...profile.hemi));
    for (const [color, intensity, x, y, z] of [profile.key, profile.fill]) {
      const light = new THREE.DirectionalLight(color, intensity);
      light.position.set(x, y, z);
      scene.add(light);
    }

    const renderer = session.renderer = new THREE.WebGLRenderer({
      antialias: true, alpha: true, powerPreference: 'default'
    });
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    if (profile.filmic) {
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.2;
    }
    const canvas = renderer.domElement;
    canvas.setAttribute('aria-label', 'Rotatable CAD model');
    session.contextLost = event => {
      event.preventDefault();
      release(session, '3D viewing stopped. Try loading again.');
    };
    canvas.addEventListener('webglcontextlost', session.contextLost);
    // OrbitControls must never consume normal mouse-wheel page scrolling.
    // Zoom via the buttons or by pinching an explicitly activated model.
    canvas.addEventListener('wheel', event => event.stopImmediatePropagation(), { capture: true, passive: true });
    box.prepend(canvas);
    const camera = new THREE.PerspectiveCamera(40, 1, .01, 1000);
    const controls = session.controls = new OrbitControls(camera, canvas);
    controls.enableDamping = !matchMedia('(prefers-reduced-motion: reduce)').matches;
    controls.dampingFactor = .12;
    controls.autoRotate = false;
    controls.target.copy(sphere.center);
    controls.minDistance = sphere.radius * .45;
    controls.maxDistance = sphere.radius * 16;

    let fitted = false;
    function resize() {
      if (active !== session) return;
      const width = box.clientWidth, height = box.clientHeight;
      if (!width || !height) return;
      // Bound GPU pixel work on high-DPI phones and large monitors.
      const pixelRatio = Math.min(devicePixelRatio || 1, 1.5, Math.sqrt(1600000 / (width * height)));
      renderer.setPixelRatio(pixelRatio);
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      if (!fitted) {
        const halfVertical = THREE.MathUtils.degToRad(camera.fov) / 2;
        const halfHorizontal = Math.atan(Math.tan(halfVertical) * camera.aspect);
        const distance = sphere.radius / Math.sin(Math.min(halfVertical, halfHorizontal)) * profile.fit;
        camera.position.copy(sphere.center).add(new THREE.Vector3(...profile.direction).normalize().multiplyScalar(distance));
        fitted = true;
      }
      camera.updateProjectionMatrix();
      controls.update();
      invalidate();
    }

    function invalidate() {
      if (active === session && !session.frame && !document.hidden) {
        session.frame = requestAnimationFrame(draw);
      }
    }
    function draw() {
      session.frame = 0;
      if (active !== session || document.hidden) return;
      // Damping emits a change until movement settles. No idle render loop.
      controls.update();
      renderer.render(scene, camera);
    }
    controls.addEventListener('change', invalidate);
    session.zoom = factor => {
      const offset = camera.position.clone().sub(controls.target);
      const length = THREE.MathUtils.clamp(offset.length() * factor, controls.minDistance, controls.maxDistance);
      camera.position.copy(controls.target).add(offset.setLength(length));
      controls.update();
      invalidate();
    };
    session.resizeObserver = new ResizeObserver(resize);
    session.resizeObserver.observe(box);
    resize();
    if (active !== session) return;
    box.classList.remove('cad-loading');
    box.classList.add('cad-active');
    box.removeAttribute('aria-busy');
    session.status.textContent = '';
    session.toolbar.querySelectorAll('[data-zoom]').forEach(button => button.disabled = false);
    invalidate();
  } catch (error) {
    if (active !== session) return;
    console.warn('CAD viewer:', box.dataset.model, error);
    release(session, '3D model unavailable. Tap to retry.');
  }
}

for (const box of document.querySelectorAll('.cad-interactive')) {
  box.querySelector('.cad-start').addEventListener('click', () => activate(box));
  box.querySelector('.cad-done').addEventListener('click', () => {
    if (active?.box === box) {
      release();
      box.querySelector('.cad-start').focus({ preventScroll: true });
    }
  });
  box.querySelectorAll('[data-zoom]').forEach(button => button.addEventListener('click', () => {
    if (active?.box === box) active.zoom?.(Number(button.dataset.zoom));
  }));
}
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && active) {
    const start = active.start;
    release();
    start.focus({ preventScroll: true });
  }
});
document.addEventListener('pointerdown', event => {
  if (active && !active.box.contains(event.target)) release();
}, { passive: true });
document.addEventListener('visibilitychange', () => {
  if (document.hidden) release();
});
window.addEventListener('pagehide', () => release());
