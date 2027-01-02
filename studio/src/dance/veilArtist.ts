import * as THREE from "three";
import {
  createArtistFollowController,
  createReducedMotionChecker,
  isArtistFollowEnabled,
} from "./artistFollow";
import type { Direction } from "./direction";

export type VeilArtistOptions = {
  artistFollow?: boolean;
  reducedMotion?: () => boolean;
};

// Damped displacement in metres. Reset on teleports and animation switches.
function follow(bone: THREE.Object3D | undefined, out: THREE.Vector3) {
  const previous = new THREE.Vector3(), velocity = new THREE.Vector3(), target = new THREE.Vector3();
  let ready = false;
  return (dt: number, wind: THREE.Vector3, enabled: boolean) => {
    if (!bone || !enabled || dt <= 0 || dt > .12) {
      velocity.setScalar(0);
      out.setScalar(0);
      ready = false;
      return;
    }
    bone.getWorldPosition(target);
    if (!ready) previous.copy(target);
    target.sub(previous);
    previous.add(target);
    ready = true;
    if (target.length() > .3) target.setScalar(0);
    target.multiplyScalar(-.009 / dt).addScaledVector(wind, .15).clampLength(0, .016);
    const steps = Math.ceil(dt * 120), h = dt / steps;
    for (let i = 0; i < steps; i++) {
      velocity.addScaledVector(target, 340*h).addScaledVector(out, -340*h).multiplyScalar(Math.exp(-21*h));
      out.addScaledVector(velocity, h).clampLength(0, .019);
    }
  };
}

export function createVeilArtist(
  model: THREE.Object3D,
  fabric: THREE.Vector3[],
  options?: VeilArtistOptions,
) {
  const bones = new Map<string, THREE.Bone>();
  model.traverse(b => {
    if (b instanceof THREE.Bone) bones.set(b.name.replace(/^mixamorig:?/, ""), b);
  });
  const head = bones.get("Head"), neck = bones.get("Neck");
  if (!head || !neck) return;
  const offset = head.getWorldQuaternion(new THREE.Quaternion()).invert()
    .multiply(model.getWorldQuaternion(new THREE.Quaternion()));
  const followOptIn = options?.artistFollow ?? isArtistFollowEnabled();
  const isReducedMotion = options?.reducedMotion ?? createReducedMotionChecker();
  const artistFollow = followOptIn ? createArtistFollowController() : null;
  const hipsBone = bones.get("Hips");
  const leftHandBone = bones.get("LeftHand");
  const rightHandBone = bones.get("RightHand");
  const hipsPos = new THREE.Vector3();
  const leftHandPos = new THREE.Vector3();
  const rightHandPos = new THREE.Vector3();
  const cloth = artistFollow ? null : ["Hips", "LeftHand", "RightHand"].map((name, i) => follow(bones.get(name), fabric[i]));
  const chest = bones.get("Spine2");
  const fingers = [...bones].flatMap(([name, bone]) => {
    const m = name.match(/^(Left|Right)Hand(Index|Middle|Ring|Pinky)([123])$/);
    if (!m) return [];
    const rank = ["Index", "Middle", "Ring", "Pinky"].indexOf(m[2]);
    return [{ bone, rank, phase: (m[1] === "Left" ? 0 : 1.4) + rank * .23, joint: Number(m[3]) }];
  });
  const saved = [neck, head, ...(chest ? [chest] : []), ...fingers.map(f => f.bone)].map(b => ({ b, q: b.quaternion.clone() }));
  const pos = new THREE.Vector3(), local = new THREE.Vector3(), rotation = new THREE.Quaternion();
  const face = new THREE.Quaternion(), parent = new THREE.Quaternion(), axis = new THREE.Vector3();
  let applied = false, yaw = 0, pitch = 0, tilt = 0, shoulder = 0;
  function roll(bone: THREE.Bone, angle: number) {
    bone.parent!.getWorldQuaternion(parent).invert();
    axis.set(0, 0, 1).applyQuaternion(face).applyQuaternion(parent);
    bone.quaternion.premultiply(rotation.setFromAxisAngle(axis, angle));
  }
  function turn(bone: THREE.Bone, fraction: number) {
    bone.parent!.getWorldQuaternion(parent).invert();
    axis.set(0, 1, 0).applyQuaternion(parent);
    bone.quaternion.premultiply(rotation.setFromAxisAngle(axis, yaw * fraction));
    axis.set(1, 0, 0).applyQuaternion(face).applyQuaternion(parent);
    bone.quaternion.premultiply(rotation.setFromAxisAngle(axis, -pitch * fraction));
  }
  return {
    position: () => head.getWorldPosition(pos),
    // Restore the underlying animation even for bones without mixer tracks.
    restore() {
      if (applied) for (const { b, q } of saved) b.quaternion.copy(q);
      applied = false;
    },
    update(dt: number, camera: THREE.Camera, beat: number, wind: THREE.Vector3, cue?: Direction) {
      if (artistFollow) {
        if (isReducedMotion()) {
          artistFollow.reset(fabric);
          yaw = pitch = tilt = shoulder = 0;
          return;
        }
        artistFollow.updateFabric(
          dt,
          hipsBone ? hipsBone.getWorldPosition(hipsPos) : undefined,
          leftHandBone ? leftHandBone.getWorldPosition(leftHandPos) : undefined,
          rightHandBone ? rightHandBone.getWorldPosition(rightHandPos) : undefined,
          wind,
          !!cue,
          fabric,
        );
        if (!cue) {
          artistFollow.resetGaze();
          yaw = pitch = tilt = shoulder = 0;
          return;
        }
        for (const { b, q } of saved) q.copy(b.quaternion);
        applied = true;
        const u = cue.progress, smooth = THREE.MathUtils.smoothstep;
        const envelope = smooth(u, .06, .43) * (1 - smooth(u, .81, 1));
        const opening = cue.look ? envelope : 0;
        if (!cue.naturalHands) for (const { bone, rank, phase, joint } of fingers) {
          const wave = Math.sin(beat * Math.PI / 2 - phase - joint * .14);
          bone.rotateX((.018 + rank * .009 + wave * .036 - opening * .045) / Math.sqrt(joint));
          if (joint === 1) {
            const sign = bone.name.includes("Left") ? 1 : -1;
            bone.rotateZ(sign * (1.35 - rank) * (.011 + opening * .024));
          }
        }
        head.getWorldQuaternion(face).multiply(offset);
        local.subVectors(camera.position, head.getWorldPosition(pos)).normalize()
          .applyQuaternion(rotation.copy(face).invert());
        const followPose = artistFollow.updateGaze(dt, beat, local, camera.position, pos, cue);
        yaw = followPose.yaw;
        pitch = followPose.pitch;
        tilt = followPose.tilt;
        shoulder = followPose.shoulder;
        if (chest) roll(chest, shoulder);
        turn(neck, .36);
        turn(head, .64);
        roll(head, tilt);
        return followPose.gaze;
      }

      for (const move of cloth!) move(dt, wind, !!cue);
      if (!cue) {
        yaw = pitch = tilt = shoulder = 0;
        return;
      }
      for (const { b, q } of saved) q.copy(b.quaternion);
      applied = true;
      const u = cue.progress, smooth = THREE.MathUtils.smoothstep;
      const reveal = cue.acting === "reveal", wink = cue.acting === "wink";
      const wistful = cue.acting === "wistful", resolve = cue.acting === "resolve";
      const farewell = cue.acting === "farewell";
      const envelope = smooth(u, .06, .43) * (1 - smooth(u, .81, 1));
      const release = farewell ? smooth(u, .72, .99) : 0;
      const opening = cue.look ? envelope : 0;
      if (!cue.naturalHands) for (const { bone, rank, phase, joint } of fingers) {
        const wave = Math.sin(beat * Math.PI / 2 - phase - joint * .14);
        bone.rotateX((.018 + rank * .009 + wave * .036 - opening * .045) / Math.sqrt(joint));
        if (joint === 1) {
          const sign = bone.name.includes("Left") ? 1 : -1;
          bone.rotateZ(sign * (1.35 - rank) * (.011 + opening * .024));
        }
      }
      head.getWorldQuaternion(face).multiply(offset);
      local.subVectors(camera.position, head.getWorldPosition(pos)).normalize()
        .applyQuaternion(rotation.copy(face).invert());
      const hit = cue.poseAt === undefined ? 0 : 1 - smooth(Math.abs(u - cue.poseAt), .06, .24);
      const engage = cue.look ? smooth(local.z, .18, .78) * (cue.poseAt === undefined ? 1 : .42 + .58 * hit) : 0;
      // The eyes settle first, followed by the chin and finally the shoulders.
      const away = 1 - smooth(u, .08, wistful ? .58 : .42);
      const eyesAway = 1 - smooth(u, .07, wistful ? .39 : .26);
      const side = cue.look === "side" ? -.27 * away : 0;
      const down = (cue.look === "down" ? -.22 * away : 0) - .18 * release;
      const angle = wistful ? .117 : wink ? .094 : resolve ? -.039 : -.083;
      tilt = THREE.MathUtils.damp(tilt, engage * angle * envelope, 8, dt);
      shoulder = THREE.MathUtils.damp(shoulder, -.34 * tilt, 5, dt);
      if (chest) roll(chest, shoulder);
      const clamp = THREE.MathUtils.clamp;
      const y = Math.atan2(local.x, local.z), p = Math.asin(clamp(local.y, -1, 1));
      yaw = THREE.MathUtils.damp(yaw, engage * clamp(.79*y + side, -.48, .48), 9, dt);
      pitch = THREE.MathUtils.damp(pitch, engage * clamp(.79*p + down, -.31, .31), 9, dt);
      turn(neck, .36);
      turn(head, .64);
      roll(head, tilt);
      if (!cue.look) return;
      const lock = Math.max(hit, smooth(u, .35, .6) * (1 - smooth(u, .75, .96)));
      const blink = (1 - hit) * smooth(u, .09, .108) * (1 - smooth(u, .108, .15));
      const winkWeight = wink ? smooth(u, .42, .49) * (1 - smooth(u, .52, .64)) : 0;
      const smile = smooth(u, wink ? .12 : .31, wink ? .5 : .65)
        * (cue.smile ?? 0) * (1 - .48 * release) * (resolve ? 1 - smooth(u, .66, .9) : 1);
      const glance = cue.look === "side" ? -.4 * eyesAway : 0;
      const lowered = cue.look === "down" ? -.34 * eyesAway : 0;
      return {
        x: engage * clamp(y - yaw + glance + .014 * Math.sin(beat * 3.1), -.26, .26),
        y: engage * clamp(p - pitch + lowered - .27 * release, -.2, .2),
        lower: Math.max(-down * 1.6, reveal || resolve ? .51 * blink : 0),
        smile, wink: winkWeight, lock,
        brow: wistful ? -.48 * envelope : (wink ? .59 : .26) * envelope,
        focus: resolve ? smooth(u, .48, .84) : 0,
        part: (reveal || wistful ? .12 : .045) * Math.sin(Math.PI * u),
      };
    },
  };
}
