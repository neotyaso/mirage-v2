import * as THREE from "three";

export type MotionFrame = {
  time: number;
  speed: number;
  facing: number;
  hand: boolean;
  pose: boolean;
};

// Sample an isolated FK hierarchy. Never seek the live mixer or copy GPU assets.
export function createMotionProbe(model: THREE.Object3D) {
  function copy(node: THREE.Object3D): THREE.Object3D {
    const out = new THREE.Object3D();
    out.name = node.name;
    out.position.copy(node.position);
    out.quaternion.copy(node.quaternion);
    out.scale.copy(node.scale);
    for (const child of node.children) if (!(child instanceof THREE.Mesh)) out.add(copy(child));
    return out;
  }
  const root = copy(model);
  const bone = (name: string) => root.getObjectByName("mixamorig" + name);
  const head = bone("Head");
  if (!head) return;
  const neutral = head.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(root.quaternion);
  const hands = ["Left", "Right"].flatMap(side =>
    ["Hand", "HandIndex4", "HandMiddle4", "HandThumb4", "HandPinky4"].map(key => bone(side + key)))
    .filter((n): n is THREE.Object3D => !!n);
  const joints = [head, ...["LeftHand", "RightHand", "LeftFoot", "RightFoot", "Hips"].map(bone)]
    .filter((n): n is THREE.Object3D => !!n);
  const center = new THREE.Vector3(), point = new THREE.Vector3(), facing = new THREE.Vector3();
  const orientation = new THREE.Quaternion();
  return (clip: THREE.AnimationClip, start: number) => {
    const mixer = new THREE.AnimationMixer(root);
    const action = mixer.clipAction(clip).setLoop(THREE.LoopOnce, 1);
    action.clampWhenFinished = true;
    action.play();
    const prev = joints.map(() => new THREE.Vector3());
    const frames: MotionFrame[] = [];
    let peak = 0;
    for (let i = 0; i < clip.duration * 10; i++) {
      mixer.setTime(i / 10);
      root.updateMatrixWorld(true);
      head.getWorldQuaternion(orientation).multiply(neutral);
      facing.set(0, 0, 1).applyQuaternion(orientation);
      center.set(0, .095, .06).applyQuaternion(orientation).add(point.setFromMatrixPosition(head.matrixWorld));
      const hand = hands.some(n => point.setFromMatrixPosition(n.matrixWorld).distanceTo(center) < .17);
      let speed = 0;
      joints.forEach((joint, j) => {
        point.setFromMatrixPosition(joint.matrixWorld);
        if (i) speed += point.distanceTo(prev[j]) * 10 / joints.length;
        prev[j].copy(point);
      });
      const pose = peak > .49 && speed < peak*.31 && speed < .26;
      peak = Math.max(speed, peak * .87);
      frames.push({ time: start+i/10, facing: facing.z, speed, hand, pose });
    }
    mixer.stopAllAction();
    mixer.uncacheRoot(root);
    return frames;
  };
}
