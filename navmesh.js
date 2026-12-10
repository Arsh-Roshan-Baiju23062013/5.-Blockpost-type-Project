/* global AFRAME */

/**
 * navmesh-builder
 * Builds a walkable grid + wireframe mesh from a ground entity and obstacle
 * boxes, and exposes collision checks and A* pathfinding.
 */
AFRAME.registerComponent('navmesh-builder', {
  schema: {
    ground: { type: 'selector' },
    obstacles: { type: 'string', default: '.obstacle' },
    cellSize: { type: 'number', default: 0.5 },
    agentRadius: { type: 'number', default: 0.4 },
    yOffset: { type: 'number', default: 0.03 },
    stepHeight: { type: 'number', default: 0.3 },   // obstacles lower than this are walked over (floor slabs)
    agentHeight: { type: 'number', default: 1.8 }   // obstacles higher than this are walked under (roofs, lintels)
  },

  init() {
    this.walkableGrid = [];
    this.obstacleBoxes = [];
    this.cols = 0;
    this.rows = 0;
    this.bounds = null;
    this.ready = false;

    const build = () => {
      // Small delay so every entity's geometry/mesh exists before measuring
      setTimeout(() => this.buildNavMesh(), 50);
    };

    if (this.el.sceneEl.hasLoaded) build();
    else this.el.sceneEl.addEventListener('loaded', build);
  },

  buildNavMesh() {
    const THREE = AFRAME.THREE;
    const { ground, obstacles, cellSize, agentRadius, yOffset, stepHeight, agentHeight } = this.data;
    if (!ground) {
      console.warn('[navmesh-builder] ground selector matched nothing');
      return;
    }

    ground.object3D.updateMatrixWorld(true);
    const groundBox = new THREE.Box3().setFromObject(ground.object3D);
    this.bounds = groundBox;

    // Obstacle footprints: expanded by agentRadius in X/Z only, and skipped if
    // they are too low to block (floor slabs) or too high to block (roofs, lintels).
    this.obstacleBoxes = [];
    Array.from(this.el.sceneEl.querySelectorAll(obstacles)).forEach((el) => {
      el.object3D.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(el.object3D);
      if (box.max.y <= stepHeight || box.min.y >= agentHeight) return;
      box.min.x -= agentRadius; box.max.x += agentRadius;
      box.min.z -= agentRadius; box.max.z += agentRadius;
      this.obstacleBoxes.push(box);
    });

    const width = groundBox.max.x - groundBox.min.x;
    const depth = groundBox.max.z - groundBox.min.z;
    this.cols = Math.floor(width / cellSize);
    this.rows = Math.floor(depth / cellSize);

    const raycaster = new THREE.Raycaster();
    const down = new THREE.Vector3(0, -1, 0);
    const rayOriginY = groundBox.max.y + 10;

    const positions = [];
    const indices = [];
    let vertexCount = 0;

    this.walkableGrid = Array.from({ length: this.rows }, () => Array(this.cols).fill(false));

    for (let r = 0; r < this.rows; r++) {
      for (let c = 0; c < this.cols; c++) {
        const x0 = groundBox.min.x + c * cellSize;
        const z0 = groundBox.min.z + r * cellSize;
        const x1 = x0 + cellSize;
        const z1 = z0 + cellSize;
        const cx = x0 + cellSize * 0.5;
        const cz = z0 + cellSize * 0.5;

        // Block the cell if ANY part of it overlaps an expanded obstacle
        const blocked = this.obstacleBoxes.some(
          (b) => x1 > b.min.x && x0 < b.max.x && z1 > b.min.z && z0 < b.max.z
        );
        if (blocked) continue;

        raycaster.set(new THREE.Vector3(cx, rayOriginY, cz), down);
        const hits = raycaster.intersectObject(ground.object3D, true);
        if (hits.length === 0) continue;

        this.walkableGrid[r][c] = true;
        const y = hits[0].point.y + yOffset;

        positions.push(x0, y, z0, x1, y, z0, x1, y, z1, x0, y, z1);
        indices.push(
          vertexCount, vertexCount + 2, vertexCount + 1,
          vertexCount, vertexCount + 3, vertexCount + 2
        );
        vertexCount += 4;
      }
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();

    const material = new THREE.MeshBasicMaterial({
      color: 0x22c55e,
      wireframe: true,
      transparent: true,
      opacity: 0.65,
      side: THREE.DoubleSide
    });

    this.el.setObject3D('mesh', new THREE.Mesh(geometry, material));
    this.ready = true;
    console.log(
      `[navmesh-builder] built ${this.cols}x${this.rows} grid, ` +
      `${this.obstacleBoxes.length} blocking obstacles, ${vertexCount / 4} walkable cells`
    );
  },

  worldToGrid(pos) {
    const { cellSize } = this.data;
    const c = Math.floor((pos.x - this.bounds.min.x) / cellSize);
    const r = Math.floor((pos.z - this.bounds.min.z) / cellSize);
    return {
      r: Math.max(0, Math.min(this.rows - 1, r)),
      c: Math.max(0, Math.min(this.cols - 1, c))
    };
  },

  /**
   * Precise point test: inside ground bounds and outside every expanded
   * obstacle box. (Not limited to grid resolution.)
   */
  isWalkable(x, z) {
    if (!this.ready) return true; // don't trap the player before the build finishes
    const b = this.bounds;
    if (x < b.min.x || x > b.max.x || z < b.min.z || z > b.max.z) return false;
    for (const box of this.obstacleBoxes) {
      if (x > box.min.x && x < box.max.x && z > box.min.z && z < box.max.z) return false;
    }
    return true;
  },

  getRandomWalkablePosition() {
    if (!this.ready) return new AFRAME.THREE.Vector3(0, 0, 0);
    const walkable = [];
    for (let r = 0; r < this.rows; r++) {
      for (let c = 0; c < this.cols; c++) {
        if (this.walkableGrid[r][c]) walkable.push([r, c]);
      }
    }
    if (walkable.length === 0) return new AFRAME.THREE.Vector3(0, 0, 0);
    const [r, c] = walkable[Math.floor(Math.random() * walkable.length)];
    return this.gridToWorld(r, c);
  },

  gridToWorld(r, c) {
    const { cellSize } = this.data;
    return new AFRAME.THREE.Vector3(
      this.bounds.min.x + (c + 0.5) * cellSize,
      0,
      this.bounds.min.z + (r + 0.5) * cellSize
    );
  },

  findPath(startPos, endPos) {
    if (!this.ready) return [];

    const start = this.worldToGrid(startPos);
    const goal = this.worldToGrid(endPos);
    if (!this.walkableGrid[goal.r]?.[goal.c]) return [];

    const key = (r, c) => `${r},${c}`;
    const open = [{ r: start.r, c: start.c, g: 0, f: 0 }];
    const cameFrom = new Map();
    const gScore = new Map([[key(start.r, start.c), 0]]);
    const closed = new Set();

    const dirs = [
      [1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1],
      [1, 1, 1.414], [1, -1, 1.414], [-1, 1, 1.414], [-1, -1, 1.414]
    ];

    while (open.length > 0) {
      // Pop the lowest-f node
      let best = 0;
      for (let i = 1; i < open.length; i++) if (open[i].f < open[best].f) best = i;
      const curr = open.splice(best, 1)[0];
      const currKey = key(curr.r, curr.c);

      if (curr.r === goal.r && curr.c === goal.c) {
        const path = [];
        let k = currKey;
        while (k) {
          const [r, c] = k.split(',').map(Number);
          path.unshift(this.gridToWorld(r, c));
          k = cameFrom.get(k);
        }
        return path;
      }

      if (closed.has(currKey)) continue;
      closed.add(currKey);

      for (const [dr, dc, cost] of dirs) {
        const nr = curr.r + dr;
        const nc = curr.c + dc;
        if (nr < 0 || nr >= this.rows || nc < 0 || nc >= this.cols) continue;
        if (!this.walkableGrid[nr][nc]) continue;

        // No corner cutting on diagonals
        if (dr !== 0 && dc !== 0) {
          if (!this.walkableGrid[curr.r + dr][curr.c] || !this.walkableGrid[curr.r][curr.c + dc]) continue;
        }

        const nKey = key(nr, nc);
        if (closed.has(nKey)) continue;

        const tentativeG = curr.g + cost;
        if (tentativeG < (gScore.get(nKey) ?? Infinity)) {
          cameFrom.set(nKey, currKey);
          gScore.set(nKey, tentativeG);
          const h = Math.hypot(goal.r - nr, goal.c - nc);
          open.push({ r: nr, c: nc, g: tentativeG, f: tentativeG + h });
        }
      }
    }

    return [];
  }
});

/**
 * nav-agent: moves an entity along an A* path to a clicked point.
 */
AFRAME.registerComponent('nav-agent', {
  schema: {
    navmesh: { type: 'selector' },
    speed: { type: 'number', default: 4 }
  },

  init() {
    this.path = [];
    this.el.sceneEl.addEventListener('click', (evt) => {
      const intersection = evt.detail?.intersection;
      if (!intersection || !this.data.navmesh) return;

      const nav = this.data.navmesh.components['navmesh-builder'];
      if (!nav) return;

      const newPath = nav.findPath(this.el.object3D.position, intersection.point);
      if (newPath.length > 0) this.path = newPath;
    });
  },

  tick(time, delta) {
    if (this.path.length === 0) return;

    const dt = Math.min(delta / 1000, 0.1);
    const pos = this.el.object3D.position;
    const target = this.path[0];

    const dx = target.x - pos.x;
    const dz = target.z - pos.z;
    const dist = Math.hypot(dx, dz);

    if (dist < 0.1) {
      this.path.shift();
      return;
    }

    const step = Math.min(dist, this.data.speed * dt);
    pos.x += (dx / dist) * step;
    pos.z += (dz / dist) * step;
  }
});

/**
 * navmesh-constrain. Keeps the entity on walkable ground and slides along
 * obstacle edges. Put it LAST in the camera's attribute list so it runs
 * after wasd-controls each frame.
 */
AFRAME.registerComponent('navmesh-constrain', {
  schema: {
    navmesh: { type: 'selector' }
  },

  init() {
    this.lastValidPos = new AFRAME.THREE.Vector3();
    this.initialized = false;
  },

  tick() {
    const nav = this.data.navmesh?.components['navmesh-builder'];
    if (!nav || !nav.ready) return;

    const pos = this.el.object3D.position;

    if (!this.initialized) {
      this.lastValidPos.copy(pos);
      this.initialized = true;
      return;
    }

    if (nav.isWalkable(pos.x, pos.z)) {
      this.lastValidPos.copy(pos);
      return;
    }

    // Slide along whichever axis is still free
    if (nav.isWalkable(pos.x, this.lastValidPos.z)) {
      pos.z = this.lastValidPos.z;
    } else if (nav.isWalkable(this.lastValidPos.x, pos.z)) {
      pos.x = this.lastValidPos.x;
    } else {
      pos.x = this.lastValidPos.x;
      pos.z = this.lastValidPos.z;
    }
    this.lastValidPos.copy(pos);
  }
});

/**
 * enemy-bot: chases the target along the navmesh; respawns after being shot.
 */
AFRAME.registerComponent('enemy-bot', {
  schema: {
    navmesh: { type: 'selector' },
    target: { type: 'selector' },
    speed: { type: 'number', default: 2.2 }
  },

  init() {
    this.path = [];
    this.repathTimer = 0;
    this.alive = false;
    this.spawned = false;
  },

  respawn() {
    const nav = this.data.navmesh?.components['navmesh-builder'];
    if (!nav || !nav.ready) return false;
    const pos = nav.getRandomWalkablePosition();
    this.el.object3D.position.set(pos.x, 0.75, pos.z);
    this.el.setAttribute('visible', true);
    this.path = [];
    this.alive = true;
    this.spawned = true;
    return true;
  },

  hit() {
    if (!this.alive) return;
    this.alive = false;
    this.el.setAttribute('visible', false);
    this.el.sceneEl.emit('enemy-killed');
    setTimeout(() => this.respawn(), 1200);
  },

  tick(time, delta) {
    // Spawn as soon as the navmesh is ready
    if (!this.spawned) {
      this.respawn();
      return;
    }
    if (!this.alive || !this.data.navmesh || !this.data.target) return;
    const nav = this.data.navmesh.components['navmesh-builder'];
    if (!nav || !nav.ready) return;

    const dt = Math.min(delta / 1000, 0.1);
    this.repathTimer += dt;

    if (this.repathTimer >= 0.6) {
      this.repathTimer = 0;
      this.path = nav.findPath(this.el.object3D.position, this.data.target.object3D.position);
    }

    if (this.path.length === 0) return;

    const pos = this.el.object3D.position;
    const next = this.path[0];
    const dx = next.x - pos.x;
    const dz = next.z - pos.z;
    const dist = Math.hypot(dx, dz);

    if (dist < 0.15) {
      this.path.shift();
      return;
    }

    const step = Math.min(dist, this.data.speed * dt);
    pos.x += (dx / dist) * step;
    pos.z += (dz / dist) * step;
  }
});

/**
 * player-shooter: attach to the camera. Click or Space fires a raycast
 * with a short-lived tracer line.
 */
AFRAME.registerComponent('player-shooter', {
  init() {
    const THREE = AFRAME.THREE;
    this.raycaster = new THREE.Raycaster();
    this.center = new THREE.Vector2(0, 0);

    window.addEventListener('mousedown', (e) => {
      if (e.target.tagName === 'BUTTON') return;
      this.shoot();
    });
    window.addEventListener('keydown', (e) => {
      if (e.code === 'Space') this.shoot();
    });
  },

  shoot() {
    const THREE = AFRAME.THREE;
    const cam = this.el.getObject3D('camera');
    if (!cam) return;

    this.raycaster.setFromCamera(this.center, cam);

    const enemyMeshes = [];
    this.el.sceneEl.querySelectorAll('.enemy').forEach((el) => {
      if (el.getAttribute('visible') !== false) {
        el.object3D.traverse((obj) => {
          if (obj.isMesh) {
            obj.userData.enemyEl = el;
            enemyMeshes.push(obj);
          }
        });
      }
    });

    const hits = this.raycaster.intersectObjects(enemyMeshes, false);
    const start = new THREE.Vector3();
    cam.getWorldPosition(start);
    start.y -= 0.15;

    const dir = new THREE.Vector3();
    cam.getWorldDirection(dir);
    const end = hits.length > 0 ? hits[0].point : start.clone().add(dir.multiplyScalar(25));

    this.spawnTracer(start, end);

    if (hits.length > 0) {
      hits[0].object.userData.enemyEl?.components['enemy-bot']?.hit();
    }
  },

  spawnTracer(start, end) {
    const THREE = AFRAME.THREE;
    const geom = new THREE.BufferGeometry().setFromPoints([start, end]);
    const mat = new THREE.LineBasicMaterial({ color: 0x38bdf8 });
    const line = new THREE.Line(geom, mat);
    this.el.sceneEl.object3D.add(line);
    setTimeout(() => {
      this.el.sceneEl.object3D.remove(line);
      geom.dispose();
      mat.dispose();
    }, 80);
  }
});
