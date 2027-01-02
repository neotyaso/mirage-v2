import * as THREE from "three";
import type { LiveCue } from "./liveScore";

export function createLiveRig() {
  const enabled = typeof location === "undefined" || new URLSearchParams(location.search).get("live") !== "0";
  const beams = Array.from({ length: 6 }, () => new THREE.Vector4(0, 0, 0, 0));
  const state = new THREE.Vector4(0, 0, 0, 0); // darkness, backlight, slow clock, beam gain
  const accent = new THREE.Color();
  const target = new THREE.Color();
  const crimson = new THREE.Color(0xff0924);
  const blue = new THREE.Color(0x8761ff);
  const white = new THREE.Color(0xfff6ee);
  let voice = 0;
  let hit = 0;
  let lastBeat: number | undefined;
  const uniforms = { rearBeams: { value: beams }, liveState: { value: state }, accent: { value: accent } };
  return { uniforms, state, accent, get voice() { return voice; },
    update(dt: number, beat: number, cue?: LiveCue) {
      if (!enabled || !cue) {
        state.set(0,0,0,0);
        voice = hit = 0;
        lastBeat = undefined;
        for (const beam of beams) beam.set(0, 0, 0, 0);
        return;
      }
      const { phase, dark, kick, bass, warmth, finale } = cue;
      dt = Number.isFinite(dt) ? Math.max(0, dt) : 0;
      const first = lastBeat === undefined || beat < lastBeat || beat - lastBeat > 1;
      lastBeat = beat;
      const k = first ? 1 : 1-Math.exp(-dt*8);
      const hot = phase === "dance" || phase === "drop";
      const close = phase === "verse" || phase === "bridge";
      const side = Math.floor(beat/2)%2 ? 1 : -1;
      const build = Math.max(0, Math.min(1, cue.buildProgress ?? dark));
      const vertical = phase === "drop" && !finale && Math.floor(beat/8)%4 === 2;
      hit = first ? cue.snare : Math.max(cue.snare, hit*Math.exp(-dt*6));
      voice += (cue.voice-voice)*k;
      state.x += (dark-state.x)*(first ? 1 : 1-Math.exp(-dt*14));
      state.y = (.33 + .15*bass*(1+Math.cos(beat*Math.PI/2)) + .36*kick)
        * (phase === "outro" ? 1-dark : 1);
      state.z = beat*.24;
      const gain = hot ? (finale ? 1 : .78) :
        phase === "build" ? .46 + .22*build : close ? .29 : 0;
      state.w += (gain-state.w)*k;
      target.setHex(0xffbd59).lerp(blue, (1-warmth)*.52);
      if (phase === "bridge") target.copy(blue);
      else if (phase === "verse") target.copy(white);
      else if (!hot) target.copy(crimson);
      accent.lerp(target, k);
      for (let i=0; i<6; i++) {
        const beam = beams[i];
        const x = (i-2.5)*.82;
        const wave = Math.sin(beat*Math.PI/4-i*.65);
        const travel = THREE.MathUtils.smoothstep(build - .08*Math.abs(i-2.5), 0, .8);
        const aim = phase === "build" ? x*(1.08-.94*build) :
          finale ? 1.65*x : phase === "dance" ? -x*1.22 : vertical ? x : x*1.42 + .62*wave;
        const depth = phase === "build" ? -3.75 + 3.3*travel :
          vertical ? -3.24 : finale ? -1.24 - .44*Math.abs(i-2.5) : -1.32 + (hot ? 1.36*wave : 0);
        const alternating = Math.sign(x) === side ? 1 : -1;
        const chase = .82+.18*wave;
        const intensity = close ? (i === 2 ? 1 : 0) :
          finale ? 1 + .09*kick : chase*(1+hit*alternating*.72);
        beam.x += (aim-beam.x)*k;
        beam.y += (depth-beam.y)*k;
        beam.z += (intensity-beam.z)*k;
        beam.w += ((close ? 1 : i%2 ? .95 : .12)-beam.w)*k;
      }
    },
  };
}

export const liveUniforms = `
  uniform vec4 liveState;
  uniform vec4 rearBeams[6];
  uniform vec3 accent;
  vec3 veilBacklight(vec3 color) {
    float violet = smoothstep(.16,.68,accent.b-accent.r)
      * smoothstep(.0,.25,liveState.w)*(1.-liveState.x);
    vec3 cool = vec3(.36*color.r,.65*color.g,color.b+.42*color.r);
    return mix(color,cool,.72*violet);
  }
  vec3 beamColor(vec4 b) {
    return mix(vec3(1.,.012,.023),accent,b.w)*b.z*liveState.w;
  }
`;

// Closest point on a finite shaft to the viewing ray. No additional render pass.
export const liveHaze = `
  // Wind advects two scales of folded smoke through the stage in world space.
  // Nearby rays share the same density even during a camera orbit.
  float veilDensity(vec3 p, float t) {
    p += vec3(.42,-.16,.13)*t;
    vec3 curl = sin(p.zxy*vec3(2.4,1.9,2.1)+vec3(.32,-.21,.28)*t);
    vec3 w = p + .38*curl;
    float roll = sin(dot(w,vec3(1.7,4.2,1.4)) + .8*curl.y);
    float detail = sin(dot(w,vec3(-3.8,8.6,3.1))+1.8*roll);
    return smoothstep(-1.2,1.2,roll+.44*detail+.28*curl.x);
  }
  vec3 rearHaze(vec3 ray) {
    vec3 p = cameraPosition + ray * max(0.,(-3.24-cameraPosition.z)/min(-.01,ray.z));
    vec2 uv = p.xy;
    float t = liveState.z;
    float smoke = .76 + .24*veilDensity(p,t);
    vec2 center = (uv-vec2(0.,1.27))*vec2(.87,.64);
    float halo = exp(-dot(center,center))*liveState.y;
    vec3 raysRGB = vec3(0.);
    if (liveState.w > .005) {
      for(int i=0;i<6;i++){
        vec4 b = rearBeams[i];
        if(b.z < .01) continue;
        vec3 src = vec3((float(i)-2.5)*.82,3.94,-3.24);
        vec3 axis = vec3(b.x,.14,b.y)-src;
        vec3 delta = src-cameraPosition;
        vec3 across = axis-ray*dot(axis,ray);
        float u = clamp(-dot(across,delta)/max(.001,dot(across,across)),0.,1.);
        vec3 q = delta+axis*u;
        vec3 d = q-ray*max(0.,dot(q,ray));
        float radius = .035+.112*u;
        float r = dot(d,d)/(radius*radius);
        vec2 f = uv-src.xy;
        if (r > 100. && dot(f,f) > 4.) continue;
        vec3 samplePoint = cameraPosition + ray * max(0.,dot(q,ray));
        // Integrate along the ray through the wider penumbra, with capped
        // path length for a beam pointing directly into the camera.
        float path = min(.62,2.4*radius*length(axis)/max(.25,length(across)));
        float density = veilDensity(samplePoint,t);
        float haze = .5*density+.25*(veilDensity(samplePoint-ray*path,t)
                                   +veilDensity(samplePoint+ray*path,t));
        float core = exp(-r);
        float scatter = exp(-r*.085);
        float beam = (core*(.59+.76*density)+scatter*(.035+.32*haze))*(1.-.52*u);
        beam *= smoothstep(.08,.42,samplePoint.y);
        float flare = exp(-dot(f,f)*17.)+.13*exp(-f.y*f.y*680.-f.x*f.x*1.6);
        raysRGB += beamColor(b)*(beam+flare);
      }
    }
    vec2 cell = uv*14.+vec2(.25*sin(t+uv.y),-t*.45);
    float seed = fract(sin(dot(floor(cell),vec2(12.13,57.17)))*3171.);
    vec2 pt = fract(cell)-.5;
    float dust = smoothstep(.91,1.,seed)*exp(-130.*dot(pt,pt));
    // Roll off intersecting beams to preserve the red and gold separation.
    raysRGB /= 1.+.22*max(max(raysRGB.r,raysRGB.g),raysRGB.b);
    return (mix(vec3(1.,.002,.014),accent,.62*(1.-liveState.x))*halo*(.13+liveState.x*1.68)*smoke+raysRGB*(1.-liveState.x))*(1.+dust*1.35);
  }
`;
