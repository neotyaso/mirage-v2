import * as THREE from "three";
import { concertGLSL, createVeilConcert } from "./veilConcert";
import { throughSilk } from "./veilLight";

// Render only the far cloth, apron and sky into this plate. Neither the
// transparent Spark head nor the foreground threads enter the blur kernel.
export function createVeilFocus(stage: THREE.Group, rear: THREE.Mesh[], light: THREE.Texture, rig = createVeilConcert()) {
  const plate = new THREE.WebGLRenderTarget(1, 1, {
    type: THREE.HalfFloatType, depthBuffer: false,
  });
  for (const mesh of rear) mesh.layers.set(2); // Also visible to the mirror.
  const size = new THREE.Vector2();
  const rays = new THREE.Matrix4();
  const spread = new THREE.Vector2();

  const screen = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
    transparent: true, depthWrite: false,
    uniforms: {
      ...rig.uniforms,
      backgroundPlate: { value: plate.texture },
      curtainLight: { value: light },
      rays: { value: rays }, spread: { value: spread },
    },
    vertexShader: `
      uniform mat4 rays;
      varying vec2 st;
      varying vec3 look;
      void main() {
        st = uv;
        vec4 point = rays * vec4(position.xy, 0., 1.);
        look = point.xyz / point.w - cameraPosition;
        gl_Position = vec4(position.xy, 1., 1.);
      }
    `,
    fragmentShader: `
      ${throughSilk}
      uniform sampler2D backgroundPlate;
      uniform vec2 spread;
      ${concertGLSL}
      // Closest approach between the view ray and a tapered shaft in stage space.
      float shaftLight(vec3 ray, float side, float lane) {
        vec3 offset = cameraPosition - lamp(side, lane);
        vec3 axis = normalize(landing(side, lane) - lamp(side, lane));
        float alignment = dot(ray, axis);
        float t = (alignment * dot(offset, axis) - dot(offset, ray))
          / max(.001, 1. - alignment * alignment);
        vec3 q = offset + t * ray;
        float depth = max(0., dot(q, axis));
        vec3 delta = q - depth * axis;
        float width = (.031 + .036 * depth) * (1. - .58 * abs(lane));
        float beam = profile(dot(delta,delta) / (width*width), lane);
        float altitude = cameraPosition.y + t * ray.y;
        return beam * smoothstep(0., .5, t) * smoothstep(.04, .42, altitude)
          * smoothstep(0., .8, depth) * (.52 + .48 * smoothstep(.1, 2., altitude));
      }
      varying vec2 st;
      varying vec3 look;
      void main() {
        vec2 a = spread * vec2(.92, .38);
        vec2 b = spread * vec2(-.38, .92);
        vec3 color = .32 * texture2D(backgroundPlate, st).rgb;
        color += .17 * (texture2D(backgroundPlate, st + a).rgb + texture2D(backgroundPlate, st - a).rgb);
        color += .17 * (texture2D(backgroundPlate, st + b).rgb + texture2D(backgroundPlate, st - b).rgb);
        // Integrate a short shaft through the same extinction field used by
        // the drapes. Keep the shadows dark away from the amber opening.
        vec3 dir = normalize(look);
        float mist = 0.;
        for (int i = 0; i < 4; i++) {
          vec3 p = cameraPosition + dir * (4.6 + float(i) * 1.55);
          vec2 d = (p.xy - vec2(-.35, 1.58)) * vec2(.47, .38);
          float shaft = exp(-dot(d, d)) * smoothstep(.0, 2., -p.z);
          mist += shaft * exp(-2.6 * occlusion(p));
        }
        color *= vec3(.96, .87, .89);
        color += vec3(.043, .009, .004) * mist;
        // Low amber spill just behind the left train. Compute the distance
        // from the viewing ray so the pool stays put during a side orbit.
        vec3 offset = cameraPosition - vec3(-2.48, .43, -5.65);
        vec3 along = dir * max(0., -dot(offset, dir));
        vec3 falloff = (offset + along) * vec3(1.28, 3.1, .96);
        float spill = exp(-dot(falloff, falloff) - 1.5 * occlusion(cameraPosition + along));
        float relief = smoothstep(.09, .87, color.r);
        color += vec3(.68, .141, .065) * spill * (.12 + .88 * relief);
        if (wash.z > .001) {
          float shafts = 0.;
          for (int i = -1; i <= 1; ++i) {
            shafts += shaftLight(dir, -1., float(i)) + shaftLight(dir, 1., float(i));
          }
          color += (gel + .055) * (1.68 * shafts * wash.z);
        }
        gl_FragColor = vec4(color, 1.);
      }
    `,
  }));
  screen.frustumCulled = false;
  screen.layers.set(1); // The mirror must see real geometry, never this plate.
  screen.renderOrder = -200;
  stage.add(screen);

  return {
    draw(renderer: THREE.WebGLRenderer, camera: THREE.PerspectiveCamera) {
      renderer.getDrawingBufferSize(size);
      const scale = Math.min(1, 1920 / Math.max(size.x, size.y));
      plate.setSize(Math.max(1, Math.round(size.x * scale)), Math.max(1, Math.round(size.y * scale)));
      const radius = .78 + 1.55 * (1 - THREE.MathUtils.smoothstep(camera.fov, 32, 36));
      spread.set(radius / plate.width, radius / plate.height);
      const previous = renderer.getRenderTarget();
      const mask = camera.layers.mask;
      try {
        camera.layers.set(2);
        renderer.setRenderTarget(plate);
        renderer.render(stage, camera);
        rays.multiplyMatrices(camera.matrixWorld, camera.projectionMatrixInverse);
      } finally {
        camera.layers.mask = mask;
        renderer.setRenderTarget(previous);
      }
    },
    dispose() { plate.dispose(); },
  };
}
