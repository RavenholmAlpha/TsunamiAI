const real = { real: true };

/**
 * One complete task for each operation of the kernel. The model reads them in the description of sci_compute: told
 * only that there are "operation fields", it guessed their names. A test computes every one of them.
 */
export const COMPUTE_EXAMPLES: Array<
  Record<string, unknown> & { operation: string }
> = [
  {
    operation: "simplify",
    symbols: { x: real },
    expression: "sin(x)**2 + cos(x)**2",
  },
  {
    operation: "differentiate",
    symbols: { x: real },
    expression: "x**3",
    variable: "x",
    order: 2,
  },
  {
    operation: "integrate",
    symbols: { x: real, a: { positive: true } },
    expression: "exp(-a*x**2)",
    variable: "x",
    limits: ["0", "oo"],
  },
  {
    operation: "numeric_integral",
    domain: "complex",
    symbols: { t: real },
    parameters: { b: 2 },
    expression: "exp(I*b*sin(t))",
    variable: "t",
    bounds: ["0", "2*pi"],
  },
  {
    operation: "qmc_integrate",
    symbols: { x: real, y: real },
    expression: "exp(-x*y)",
    variables: ["x", "y"],
    bounds: [
      [0, 1],
      [0, 1],
    ],
    n_samples: 4096,
    seed: 1,
  },
  {
    operation: "series_sum",
    symbols: { n: { integer: true }, x: real },
    expression: "x**n/factorial(n)",
    variable: "n",
    limits: ["0", "oo"],
  },
  {
    operation: "series_expand",
    symbols: { x: real },
    expression: "sin(x)/x",
    variable: "x",
    point: "0",
    order: 6,
  },
  {
    operation: "limit",
    symbols: { x: real },
    expression: "sin(x)/x",
    variable: "x",
    point: "0",
  },
  {
    operation: "solve_equation",
    mode: "numeric",
    symbols: { x: real },
    equation: "cos(x) = x",
    variable: "x",
    bracket: [0, 1],
  },
  {
    operation: "ode_solve",
    symbols: { t: real, q: real, p: real },
    independent_variable: "t",
    states: ["q", "p"],
    rhs: ["p", "-q"],
    initial_state: [1, 0],
    t_span: [0, 10],
  },
  {
    operation: "equivalence",
    symbols: { x: real },
    left: "cos(2*x)",
    right: "1 - 2*sin(x)**2",
  },
  {
    operation: "dimensional_check",
    unit_system: "natural",
    symbol_dimensions: { m: "energy", r: "length", g: "dimensionless" },
    left: "g*m",
    right: "1/r",
  },
  {
    operation: "param_sweep",
    symbols: { x: real },
    expressions: [{ name: "J0", expression: "besselj(0, x)**2" }],
    variable: "x",
    range: [0, 10],
    n_points: 200,
  },
  {
    operation: "integral_transform",
    transform: "laplace",
    symbols: { t: { positive: true }, s: { positive: true } },
    expression: "exp(-t)",
    variable: "t",
    target_variable: "s",
  },
  {
    operation: "matrix_algebra",
    domain: "complex",
    pauli_basis: true,
    matrices: {
      A: [
        ["0", "1"],
        ["1", "0"],
      ],
    },
    target: "commutator(A, sigma_2)",
  },
  {
    operation: "dirac_trace",
    metric: "(+,-,-,-)",
    symbols: { m: real },
    four_vectors: ["p", "k"],
    indices: ["mu"],
    factors: ["slash(p) + m", "gamma_up(mu)", "slash(k) + m", "gamma_down(mu)"],
    dot_rules: { "p.p": "m**2" },
  },
  {
    operation: "two_body_cross_section",
    s: 100,
    masses: [0, 0, 0, 0],
    matrix_element_squared: "1 + cos_theta**2",
    spin_color_averaged_summed: true,
    symmetry_factor: 1,
  },
];

export const COMPUTE_TASK_DESCRIPTION = [
  'The operation with its fields. Declare every free name either in symbols, with its assumptions (real, positive, nonnegative, integer, ...), or with a value in parameters, not in both. Python syntax: **, sqrt, exp, log, sin, besselj(n, x), pi, oo; E is the number exp(1), so name an energy E0 or E_k; the imaginary unit I needs domain "complex".',
  'Several variables: integrations [{"variable":"x","limits":["0","1"]}, ...] for integrate, [{"variable":"x","bounds":[0,1]}, ...] for numeric_integral. Limits are numbers such as 0, pi/2 or oo. integrate without limits gives an antiderivative. Transforms: fourier, inverse_fourier, hankel (order), laplace.',
  "One example for each operation:",
  ...COMPUTE_EXAMPLES.map((task) => JSON.stringify(task)),
].join("\n");
