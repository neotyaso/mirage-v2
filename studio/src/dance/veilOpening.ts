import * as THREE from "three";
import type { MixamoRig } from "./mixamo";
import type { MotionData } from "./motion-clips";

export const VEIL_POSE_HOLD = 1.03;

// Frame the opening like veil.png. Angles describe each limb in the stage's
// reference frame so adjusting the torso won't move the wrists or feet with it.
function orientation(x: number, y: number, z: number) {
  const rad = THREE.MathUtils.degToRad;
  return new THREE.Quaternion().setFromEuler(new THREE.Euler(rad(x), rad(y), rad(z), "YXZ"));
}

export function createVeilOpening(rig: MixamoRig) {
  const pose: Record<string, [parent: string, orientation: THREE.Quaternion]> = {
    hips: ["", orientation(1, 42, 1)],
    spine: ["hips", orientation(0, 44, -18)],
    chest: ["spine", orientation(-1, 36, -23)],
    upperChest: ["chest", orientation(-3, 19, -10)],
    neck: ["upperChest", orientation(1, 8, 6)],
    head: ["neck", orientation(3, -9, 26)],

    rightShoulder: ["upperChest", orientation(-3, 18, -4)],
    rightUpperArm: ["rightShoulder", orientation(1, 22, 9)],
    rightLowerArm: ["rightUpperArm", orientation(2, 42, 12)],
    rightHand: ["rightLowerArm", orientation(-27, 28, 43)],
    leftShoulder: ["upperChest", orientation(-3, 20, -6)],
    leftUpperArm: ["leftShoulder", orientation(0, 12, -32)],
    leftLowerArm: ["leftUpperArm", orientation(0, 6, -40)],
    leftHand: ["leftLowerArm", orientation(-30, 7, -65)],

    leftUpperLeg: ["hips", orientation(-23, 61, -3)],
    leftLowerLeg: ["leftUpperLeg", orientation(36, 55, -6)],
    leftFoot: ["leftLowerLeg", orientation(-25, 23, -1)],
    rightUpperLeg: ["hips", orientation(-36, 36, 25)],
    rightLowerLeg: ["rightUpperLeg", orientation(59, 84, 4)],
    rightFoot: ["rightLowerLeg", orientation(58, 52, 3)],
  };
  const tracks: MotionData["tracks"] = {};
  for (const [bone, [parent, world]] of Object.entries(pose)) {
    const local = parent ? pose[parent][1].clone().invert().multiply(world) : world;
    // Cancel the extra shoulder clearance applied to imported motions.
    if (bone === "rightUpperArm") local.premultiply(orientation(0, 0, 10));
    if (bone === "leftUpperArm") local.premultiply(orientation(0, 0, -10));
    tracks[bone] = { rotation: { times: [0], values: local.toArray() } };
  }
  tracks.hips.position = { times: [0], values: [0, .85, 0] };
  const { clip } = rig.toMotionClip("VEIL opening", { duration: 1, tracks });
  const opening = rig.mixer.clipAction(clip).play();

  // Let the normal actions run in sync with the music. Their crossfade
  // interpolants still work when the first beat arrives during the release.
  return (elapsed: number) => {
    const release = THREE.MathUtils.smoothstep(elapsed, VEIL_POSE_HOLD, 1.88);
    opening.weight = 1 - release;
    for (const action of rig.actions.values()) action.weight = release;
    if (release === 1) opening.stop();
    return opening.weight;
  };
}
