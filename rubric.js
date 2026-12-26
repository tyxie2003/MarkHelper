/* Generated from rubric.json by generate_rubric.py. Do not edit. */
(() => {
  const rubric = {
  "id": "rotating-spring-system-16",
  "version": 2,
  "title": "Rotating spring system",
  "base_points": 0,
  "total_points": 16,
  "notation": "r is the radial coordinate; ell is the constant offset appearing in the velocity expression; omega is the constant angular speed; m is the mass; k is the spring constant. A dot denotes a time derivative. In part (c), alpha^2 = k/m - omega^2 when k/m > omega^2, and beta^2 = omega^2 - k/m when k/m < omega^2.",
  "policy": [
    "Award marks criterion by criterion for the correct formula, derivation, or diagram.",
    "Accept algebraically equivalent expressions and mathematically equivalent solution forms.",
    "For part (b), accept either the Euler-Lagrange equation or its correctly rearranged equation of motion when the relevant step is clear.",
    "For part (c), assess the three parameter regimes separately. The initial conditions are r(0)=r_0 and r_dot(0)=v_0.",
    "Do not deduct repeatedly for a single propagated algebraic error; mark later work according to whether it is consistent with that error.",
    "Assess part (d) using the stated explanation and diagram requirements. Accept equivalent force directions and explanations; use human review only for genuinely uncertain, missing or unreadable evidence.",
    "The listed criteria allocate 4 points for (a), 3 for (b), 5 for (c), and 4 for (d), for 16 points total."
  ],
  "criteria": [
    {
      "id": "a_lagrangian",
      "label": "(a) Lagrangian",
      "max_points": 4,
      "expected": "L = (1/2)m (r_dot^2 + 2 ell omega r_dot + omega^2(ell^2 + r^2)) - (1/2)k r^2, using the speed squared from the preceding result.",
      "correct_comment": "Correct construction of the Lagrangian."
    },
    {
      "id": "b_equation_motion",
      "label": "(b) Equation of motion",
      "max_points": 3,
      "expected": "m r_ddot = m omega^2 r - k r, equivalently r_ddot + (k/m - omega^2)r = 0.",
      "correct_comment": "Correct equation of motion."
    },
    {
      "id": "c_oscillatory",
      "label": "(c) Oscillatory regime: k/m > omega^2",
      "max_points": 2,
      "expected": "For alpha^2 = k/m - omega^2 > 0, r(t) = A cos(alpha t) + B sin(alpha t).",
      "correct_comment": "Correct oscillatory solution and definition of alpha."
    },
    {
      "id": "c_critical",
      "label": "(c) Critical regime: k/m = omega^2",
      "max_points": 1,
      "expected": "r(t) = A + B t.",
      "correct_comment": "Correct solution in the critical regime."
    },
    {
      "id": "c_exponential",
      "label": "(c) Hyperbolic regime: k/m < omega^2",
      "max_points": 2,
      "expected": "For beta^2 = omega^2 - k/m > 0, r(t) = A cosh(beta t) + B sinh(beta t).",
      "correct_comment": "Correct hyperbolic solution and definition of beta."
    },
    {
      "id": "d_normal_force",
      "label": "(d) Normal force",
      "max_points": 2,
      "expected": "Explain that the Coriolis force is perpendicular to the rod and is balanced by the normal force, so it does not contribute to the radial equation of motion.",
      "correct_comment": "Correct explanation of why the Coriolis force does not contribute to the radial equation of motion."
    },
    {
      "id": "d_diagram",
      "label": "(d) Diagram",
      "max_points": 2,
      "expected": "Provide the required correct force diagram, with Coriolis force perpendicular to the rod and cancelled by the normal force.",
      "correct_comment": "Correct diagram."
    }
  ]
};
  const freeze = value => { if (value && typeof value === "object") { Object.values(value).forEach(freeze); Object.freeze(value); } return value; };
  globalThis.__CMGradingRubric = freeze(rubric);
  globalThis.__CMGradingRubricFingerprint = "88d0958071791fb06a835c5ccdf442f7f27f35164f1041d1e1e95e4428c67d50";
})();
