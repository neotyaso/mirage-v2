export const veilGradeGLSL = /* glsl */ `
vec3 gradeVeil(vec3 rgb, float amount) {
  float k = clamp(amount, 0.0, 1.0);
  if (k <= 0.0) return rgb;
  vec3 c = max(rgb, vec3(0.0));
  float lum = dot(c, vec3(0.2126, 0.7152, 0.0722));
  float mid = lum / (lum + 0.18);
  float contrast = mix(0.94, 1.08, mid * mid * (3.0 - 2.0 * mid));
  float hi = max(lum - 0.85, 0.0);
  float shoulder = 1.0 / (1.0 + hi * 0.22);
  float lumOut = lum * contrast * shoulder;
  vec3 graded = c * (lumOut / max(lum, 1e-5));
  float coolW = 1.0 / (1.0 + lum * 10.0);
  graded *= mix(vec3(1.0), vec3(0.93, 0.98, 1.06), coolW);
  return mix(rgb, graded, k);
}
`;
