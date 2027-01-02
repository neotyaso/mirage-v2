import type * as THREE from "three";
import { clothPlayback } from "./veilMotion";
import { lightProjection, throughSilk } from "./veilLight";

export type VeilUniforms = {
  time: THREE.IUniform<number>;
  lift: THREE.IUniform<number>;
  glow: THREE.IUniform<number>;
  organza: THREE.IUniform<THREE.Texture>;
};

export const curtainVertex = `
  ${clothPlayback}
  #ifdef DENSITY_PASS
    ${lightProjection}
    uniform vec4 liveState;
  #endif
  attribute float fullness;
  uniform float time, lift, seed;
  uniform vec4 biasWind;
  varying vec2 st;
  varying vec2 grainUV;
  varying vec3 world;
  varying float pleat, train, compression;

  void main() {
    st = uv;
    grainUV = vec2(position.x + .52 * position.y, position.y - .52 * position.x);
    vec3 p = position;
    float loose = smoothstep(0., .82, uv.y);
    float gust = sin(time * .78 - uv.y * 4.6 + seed);
    float belly = sin(3.14159 * uv.y);
    float side = smoothstep(-1.5, 1.5, position.x) * 2. - 1.;
    float bias = uv.x + .046 * sin(6. * uv.y + seed) + loose * gust * .025;
    float w = bias * 23. + seed;
    pleat = sin(w) + .37 * sin(w * 2.38 + uv.y * 3.) + .13 * sin(w * 4.7);
    compression = 0.;
    float wave = 1.;
    #ifdef WIND_BAKE
      if (clothBlend > 0.) {
        vec4 swatch = movement(uv, time - biasWind.z);
        float strength = clothBlend * biasWind.w * (.34 + .66 * fullness);
        // Rotate the swatch to follow the direction of each individual cut.
        mat2 biasFrame = mat2(biasWind.x, -biasWind.y, biasWind.y, biasWind.x);
        p.xy += biasFrame * (swatch.xy * vec2(.31, .72)) * strength;
        p.z += swatch.z * .88 * strength;
        compression = swatch.w * strength;
        wave -= .79 * clothBlend * biasWind.w;
      }
    #endif
    p.z += wave * (.055 * fullness * pleat + loose * .14 * gust);
    p.z += belly * (.21 * wave + lift * .23) * gust;
    p.y += belly * (.063 * wave + .072 * lift) * sin(time * .93 - uv.y * 5.3 + seed);
    p.x += loose * (.095 * gust * wave + lift * side * .52);
    p.y += loose * (.048 * wave * fullness * sin(uv.x * 7. + uv.y * 8. - time * 1.1 + seed) + .16 * lift);
    // Ease the hanging ends onto the apron (y = -.42). The excess length
    // trails sideways and gathers into small creases rather than clipping.
    float slack = max(0., -.26 - p.y);
    train = smoothstep(0., .62, slack);
    p.y += slack * slack / (slack + .16);
    p.x -= slack * (.32 + .015 * pleat);
    p.z += slack * .14;
    p.y += train * .008 * (1. + sin(uv.x * 16. + seed));
    world = (modelMatrix * vec4(p, 1.)).xyz;
    #ifdef DENSITY_PASS
      gl_Position = vec4(2. * lightUV(world,liveState) - 1., 0., 1.);
    #else
      gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.);
    #endif
  }
`;

export const curtainFragment = `
  ${throughSilk}
  uniform sampler2D organza, silkSurface, silkFibre;
  uniform float density, sheen, seed, glow;
  uniform vec4 liveState;
  uniform vec4 wash;
  uniform vec3 gel;
  uniform vec3 rake;
  varying vec2 st;
  varying vec2 grainUV;
  varying vec3 world;
  varying float pleat, train, compression;

  void main() {
    vec3 dx = dFdx(world), dy = dFdy(world);
    vec3 normal = normalize(cross(dx, dy));
    vec3 viewDir = normalize(cameraPosition - world);
    vec3 warp = normalize(dx * dFdy(st.x) - dy * dFdx(st.x));
    vec3 weft = cross(normal, warp);
    float edge = min(st.x, 1. - st.x);
    float hem = 1. - smoothstep(.001, .003 + fwidth(st.x), edge);
    // Warp threads follow the length of the drop, even around the turnover.
    vec2 yarn = st.yx * vec2(1.33, .74) + seed * vec2(.21, .42);
    yarn.y += .12 * sin(5.7 * st.y + seed + st.x * 2.1);
    float crease = texture2D(organza, st.yx * vec2(.58,.47) + seed).r - .65;
    yarn.y += .064 * crease;
    float weave = texture2D(organza, yarn).r - .65;
    float broad = texture2D(organza, yarn, 2.5).r - .65;
    vec2 bias = mat2(1.14, -.61, .37, 1.17) * yarn;
    float fibres = texture2D(organza, bias + seed).r - texture2D(organza, bias + seed, 2.).r;
    float slub = clamp(1.04 * weave + 1.1 * crease + 3.7 * (weave - broad) + 3. * fibres, -.52, .52);
    vec2 twill = yarn * vec2(6.2, 1.69) + vec2(.14, .06) * (weave - broad);
    twill += .23 * vec2(crease, broad) + .012 * vec2(sin(st.x * 49.), sin(yarn.x * 85.));
    vec4 surface = texture2D(silkSurface, twill);
    vec4 dye = texture2D(silkFibre, twill);
    vec2 grain = grainUV * vec2(.69, .91) + seed + vec2(.019, .032) * crease;
    float fleck = texture2D(silkSurface, grain).a - .47;
    vec2 slope = (surface.rg - .5) * 1.36 + vec2(fibres * 1.6, slub * .36);
    vec3 n = normalize(normal + warp * slope.x + weft * slope.y);
    float grazing = 1. - min(1., abs(dot(n, viewDir)));
    float thickness = surface.a - .47;
    float roughness = surface.b;
    // Woven silk changes specular direction as the dominant thread turns.
    vec3 threadDir = normalize(warp * dye.a + weft * (1. - dye.a));
    vec3 lightDir = normalize(vec3(-1.35, 4.2, -4.85) - world);
    vec3 halfDir = normalize(viewDir + lightDir);
    float along = dot(threadDir, halfDir);
    float across = dot(cross(threadDir, n), halfDir);
    float exponent = 1. / max(.04, roughness * roughness);
    float spec = exp2(-exponent * (along * along * 3.2 + across * across * .32));
    float lit = .24 + .76 * abs(dot(n, lightDir));
    float shade = occlusion(world,liveState);
    float swing = sin(liveState.z*1.64);
    float rakeX = world.x - 2.7*swing + .32*(world.y-1.5);
    float shaft = liveState.w*(1.-liveState.x)*exp(-1.8*rakeX*rakeX);
    float spill = shaft*exp(-2.3*shade)*(.28+.72*lit);
    float backlight = exp(-.75 * shade);
    float ridge = .5 + .5 * sin(2.2 * pleat + .8 * slub);
    float weight = density * (1. + .29 * grazing - .09 * pleat - .81 * slub + .23 * train + .7 * thickness) + .22 * hem;
    weight += .36 * compression;
    float coverage = smoothstep(.0, max(.00001, .67 * fwidth(st.x)), edge);
    coverage *= 1. - train;
    // Thin folds can cross several times in one pixel as the gust turns.
    vec2 pixel = fwidth(st);
    coverage *= 1. - .78 * smoothstep(.024, .095, max(pixel.x, 3.8 * pixel.y));
    #ifndef RAKE_LIGHT
      // Multiplicative blend: each gauze filters the light reaching it from
      // the drops behind. Thin areas pass more red than green and blue.
      vec3 extinction = mix(vec3(.24, 1.24, 1.66), vec3(.98, 1.38, 1.87), density);
      vec3 transmission = exp(-max(.04, weight) * extinction);
      transmission.r += sheen * (.08 * ridge + .38 * slub + .10 * hem + .27 * spec * lit);
      transmission.r += density * (.28 * crease + .15 * (lit - .64) + .32 * fleck);
      transmission.r += .10 * lit * smoothstep(1., 3., abs(world.x)) * ridge;
      transmission *= mix(vec3(1.), vec3(.7,.62,.61), 1. - backlight);
      transmission *= exp(-.48*liveState.w*shade);
      transmission += spill*vec3(.17,.09,.035)*exp(-max(.0,weight));
      transmission = clamp(transmission, vec3(.10, .012, .008), vec3(1.));
      gl_FragColor = vec4(coverage * (1. - transmission), 1.);
    #else
      vec3 offset = world - rake;
      vec3 beam = vec3(offset.x * .96, (offset.y - offset.x * .31) * 4.35, offset.z * .94);
      float lamp = exp(-dot(beam, beam)) * smoothstep(.48, 1.08, world.y);
      float bounce = .13 + .87 * smoothstep(.31, 1.24, world.y);
      float edgeLight = exp(-edge * 8.) * (.10 + .31 * lit);
      float glint = (.047 + .048 * ridge + .11 * spec + .15 * grazing * grazing) * lit;
      glint += lamp * (.35 + .54 * lit + spec * .38) + edgeLight + .41 * hem;
      float light = sheen * glint * bounce * exp2(.97 * slub + .78 * crease - .93 * compression - .89 * thickness + 1.65 * fleck);
      // Long filaments in grazing light reveal the direction of the weave.
      float filament = texture2D(silkSurface, grain * vec2(.48, 1.2)).a - .47;
      light *= exp2(1.7 * filament - .44 * lamp);
      light *= mix(1., 2.07, smoothstep(1.55, 2.38, world.y));
      vec3 silk = vec3(.086, .003, .001) + dye.rgb * vec3(.89, .72, .87) * light;
      silk += vec3(.29, .039, .012) * spec * light * (.48 + grazing);
      silk *= mix(.57, 1., backlight) * (1. - .83 * wash.w);
      silk += gel * spill * (.12+.38*spec+.12*ridge);
      silk += gel * (.24 * wash.z * spec * grazing * light);
      float alpha = min(.97, 1. - exp(-1.72 * weight) + .1 * hem);
      alpha *= 1. - .66 * smoothstep(.6, .77, st.y);
      alpha *= 1. - smoothstep(.91, 1., st.y);
      gl_FragColor = vec4(silk * glow * (1.-.94*liveState.x), alpha * coverage);
    #endif
  }
`;

export const threadVertex = `
  attribute float strand;
  uniform float time, lift;
  varying vec2 st;
  varying float glint;
  void main(){
    st = uv;
    vec3 p = position;
    float bow = sin(3.14159 * uv.y);
    p.x += bow * (.044 * sin(time * .91 + strand - 4. * uv.y) + lift * .18 * sign(p.x));
    p.z += bow * .086 * sin(time * 1.13 + 2.2 * strand - uv.y * 5.);
    glint = .57 + .43 * sin(uv.y * 12. + strand * 3.8 - time * .49);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(p,1.);
  }
`;

export const threadFragment = `
  uniform vec4 liveState;
  uniform float glow;
  varying vec2 st;
  varying float glint;
  void main(){
    float thread = 1. - smoothstep(.01, .5, abs(st.x - .5));
    float taper = smoothstep(.04,.23,st.y) * (1. - smoothstep(.97,1.,st.y));
    gl_FragColor = vec4(vec3(1.67,.078,.024) * glow * (1.-liveState.x), .74 * thread * taper * (.42 + .58 * glint));
  }
`;

export const curtainBackdrop = `
  uniform vec4 wash;
  uniform vec3 gel;
  varying vec3 ray;
  uniform float glow;
  uniform sampler2D organza;
  void main() {
    vec3 d = normalize(ray);
    float azimuth = atan(d.x, -d.z);
    float windowLight = exp(-20. * d.x * d.x - 3. * pow(abs(d.y - .19), 2.));
    float sideLight = .74 * exp(-16. * pow(abs(d.z + .39), 2.));
    float sun = max(windowLight, sideLight);
    float gauze = texture2D(organza, vec2(d.y * .48, azimuth * 1.36)).r - .65;
    vec3 wall = mix(vec3(.77,.063,.024), vec3(1.57,.269,.115), sun);
    wall *= (1. + .46 * gauze + .045 * sin(azimuth * 87.)) * min(glow,1.16);
    wall *= 1. - .96 * wash.w;
    wall += gel * (sun * .3 * wash.z);
    gl_FragColor = vec4(wall, 1.);
  }
`;
