import { veilGradeGLSL } from "./veilGrade";
import { concertGLSL } from "./veilConcert";
import * as THREE from "three";

// The reflector has a custom shader. Receive the existing shadow map on a
// coplanar layer visible only to the main camera, not the mirror.
export function deckShadow() {
  const shadow = new THREE.Mesh(
    new THREE.PlaneGeometry(12, 5.4),
    new THREE.ShadowMaterial({ opacity: .34, depthWrite: false }),
  );
  shadow.receiveShadow = true;
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.y = .002;
  shadow.layers.set(1);
  return shadow;
}

const finish = `
  float hash(vec2 p) {
    vec3 q = fract(p.xyx * vec3(.1031,.1030,.0973));
    q += dot(q, q.yzx + 33.33);
    return fract((q.x+q.y)*q.z);
  }

  float grain(vec2 p) {
    vec2 a = floor(p);
    vec2 f = smoothstep(0., 1., fract(p));
    return mix(mix(hash(a),hash(a+vec2(1.,0.)),f.x),
               mix(hash(a+vec2(0.,1.)),hash(a+1.),f.x),f.y) - .5;
  }

  float pool(float x, float width) {
    return exp(-x*x/(width*width));
  }
`;

// A lower, matte floor catches the hanging ends beyond the raised deck.
export function createApron() {
  const material = new THREE.ShaderMaterial({
    transparent: true,
    vertexShader: `
      varying vec2 surface;
      void main() {
        surface = position.xy;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.);
      }`,
    fragmentShader: `
      varying vec2 surface;
      ${finish}
      void main() {
        float wash = pool(surface.x + 1.1, 3.95);
        float across = grain(surface * vec2(.19,3.));
        vec3 c = mix(vec3(.23,.025,.014), vec3(1.26,.18,.073), wash);
        c *= .88 + .21 * across + .09 * grain(surface * vec2(1.2, 8.));
        c *= .51 + .49 * smoothstep(2.6, 5.7, surface.y);
        float coverage = 1. - smoothstep(7., 21., length(surface));
        gl_FragColor = vec4(c,coverage);
      }`,
  });
  const apron = new THREE.Mesh(new THREE.PlaneGeometry(48, 48), material);
  apron.rotation.x = -Math.PI / 2;
  apron.position.y = -.42;
  apron.renderOrder = -100;
  return apron;
}

// A finite deck with a brushed finish. Use the same reflection pass as the
// legacy stage, so the live dancer and the moving cloth share the same light.
export const brushedLacquer = `
  ${concertGLSL}
  ${veilGradeGLSL}
  uniform sampler2D tDiffuse;
  uniform float glow;
  varying vec4 projected;
  varying vec2 surface;
  ${finish}

  void main() {
    if (surface.y > 2.7 || abs(surface.x) > 6.) discard;
    float rough = smoothstep(.16, 1.3, length(surface));
    float brush = grain(surface * vec2(1.2, 26.)) + .61 * grain(surface * vec2(2.7, 72.));
    float scratch = grain(surface * vec2(4., 164.));
    vec2 uv = projected.xy / projected.w;
    uv += vec2(.004 * brush, .013 * scratch) * (.27 + rough);
    vec3 mirror = texture2D(tDiffuse, uv).rgb;
    vec3 streak = vec3(0.);
    // Integrate along the wide axis of the specular lobe. Keep the image
    // tight at the boots but break up distinct inverted edges farther away.
    for (int i = -5; i <= 5; i++) {
      float k = float(i);
      vec2 spread = vec2(.002, .024) * (k + brush);
      streak += (6. - abs(k)) * texture2D(tDiffuse, uv + spread).rgb;
    }
    streak /= 36.;
    // Project the reflection ray onto a ring of soft lights around the deck.
    // Highlights follow the viewpoint rather than painting bars on the floor.
    vec2 view = normalize(surface - cameraPosition.xz * vec2(1., -1.));
    float along = dot(view, surface);
    float travel = sqrt(max(.001, 4.6 * 4.6 - dot(surface,surface) + along * along)) - along;
    vec2 hit = surface + view * travel;
    float x = 2.5 * atan(hit.x, hit.y) + .036 * brush * rough;
    float amber = .92 * pool(x + .21, .49) + 1.05 * pool(x + 1.16, .125);
    amber += .29 * pool(x - .35, .14) + .59 * pool(x + .46, .085);
    float red = 1.19 * pool(x - 1.62, .24) + .78 * pool(x + 1.77, .18);
    red += .55 * pool(x - 1.02, .14) + .88 * pool(abs(x) - 3.7, .4);
    red += .56 * pool(abs(x) - 2.34, .104);
    float fade = smoothstep(-2.75, 1.6, surface.y);
    float glints = 1. + .62 * grain(vec2(x * 23., surface.y * .43)) + .48 * grain(vec2(x * 6., surface.y * .19));
    float streaks = grain(vec2(x * 54., surface.y * .57));
    glints *= 1. + .43 * streaks;
    vec3 shine = (amber * vec3(1.,.141,.059) + .92 * red * vec3(1.,.036,.014)) * glints;
    float footprint = smoothstep(.039, .207, mirror.r);
    vec3 lacquer = mix(mirror * .48, streak * vec3(.43,.29,.27), .13 + .73 * rough);
    lacquer += mix(1., glow, .55) * shine * (.32 + .68 * fade) * mix(footprint, 1., rough * .52);
    float edgeShade = 1. - .73 * smoothstep(1.87, 3.05, abs(x)) + .54 * smoothstep(3.28, 3.9, abs(x));
    lacquer *= edgeShade;
    lacquer *= (.57 + .43 * fade) * (1. + .43 * brush + .18 * scratch + .19 * streaks);
    lacquer *= .55 + .45 * mix(footprint, 1., rough);
    lacquer += vec3(.016,.005,.003) + vec3(.018,.002,.001) * footprint;
    lacquer *= 1. - .68 * wash.w;
    lacquer = veilBacklight(lacquer);
    if (wash.z > .001) {
      float spots = 0.;
      for (int pair = 0; pair < 2; ++pair) {
        float side = float(pair) * 2. - 1.;
        for (int i = -1; i <= 1; ++i) {
          float lane = float(i);
          vec2 offset = surface - landing(side, lane).xz * vec2(1., -1.);
          float radius = .32 - .16 * abs(lane);
          vec2 drag = vec2(dot(offset, vec2(view.y, -view.x)) + .042 * brush, dot(offset, view));
          spots += profile(dot(offset, offset)/(radius*radius), lane);
          spots += .41 * exp(-pow(abs(drag.x / (.63*radius)), 2.) - .46 * abs(drag.y));
        }
      }
      lacquer += gel * wash.z * spots * (.8 + .36 * scratch + .28 * brush) * (.2 + .8 * footprint);
    }
    float lip = 2.7 - surface.y + .036 * brush;
    lacquer *= .48 + .52 * smoothstep(.0,.29,lip);
    lacquer += vec3(.18,.032,.011) * pool(lip - .095,.028) * glints;
    if (liveState.w > .005) {
      for (int i=0; i<6; i++) {
        vec4 b = rearBeams[i];
        vec2 d = surface - vec2(b.x,-b.y);
        lacquer += beamColor(b) * .48 * exp(-22.*d.x*d.x-5.*d.y*d.y);
      }
    }
    gl_FragColor = vec4(gradeVeil(lacquer,liveState.w) * (1.-.965*liveState.x), 1.);
  }
`;
