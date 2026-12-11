"""Problem-agnostic 4-tuple Method Cards and objective mathematical taxonomy.

Method cards are derived discovery projections (origin_kind in {'heuristic_index', 'ai_draft'})
that point back to immutable source blocks via anchor_block_ids; they are never
promoted to citeable literature quotations.
"""

from __future__ import annotations

import hashlib
from pathlib import Path
import re

from .core import MathSkillError, validate_id
from .normalization import normalize_for_search
from .taxonomy import load_project_taxonomy

FORBIDDEN_SUBJECTIVE_KEYS = {
    "tier",
    "tiers",
    "relevance_tier",
    "priority",
    "usefulness",
    "subjective_score",
    "is_core",
}

CARD_ORIGINS = {"heuristic_index", "ai_draft"}

# Objective physical / application object domains (used for context contrast, NOT banning math branches)
CONTEXT_DOMAIN_RULES: tuple[tuple[str, tuple[str, ...]], ...] = (
    (
        "strong_field_qed",
        (
            "strong-field qed",
            "intense background field",
            "nonlinear compton",
            "multiphoton thomson",
            "multiphoton compton",
            "breit-wheeler",
            "volkov",
            "schwinger effect",
            "furry expansion",
            "qed cascade",
            "强场",
            "非线性康普顿",
        ),
    ),
    (
        "radiation_reaction",
        (
            "radiation reaction",
            "radiation-reaction",
            "landau-lifshitz",
            "lorentz-abraham-dirac",
        ),
    ),
    (
        "structured_optics",
        (
            "paraxial diffraction",
            "off-axis bessel beam",
            "bessel beam",
            "optical tweezers",
            "laguerre-gaussian",
            "optical vortex",
            "涡旋光",
        ),
    ),
    (
        "acoustics_wave_scattering",
        (
            "acoustic",
            "cylindrical obstacle",
            "sound scattering",
            "声学",
        ),
    ),
    (
        "quantum_chromodynamics",
        (
            "qcd",
            "yang-mills",
            "heavy-ion collision",
            "color glass",
        ),
    ),
    (
        "gravitational_waves",
        (
            "gravitational wave",
            "double copy",
            "monopole pair",
        ),
    ),
    (
        "plasma_physics",
        (
            "laser-plasma",
            "particle-in-cell",
            "wakefield",
            "plasma linear collider",
        ),
    ),
    (
        "nuclear_particle_physics",
        (
            "laser-nucleus",
            "electroweak",
            "beyond the standard model",
            "muon-antimuon",
            "pion-antipion",
        ),
    ),
    (
        "fluid_continuum_mechanics",
        (
            "navier-stokes",
            "reynolds number",
            "boundary layer",
            "turbulence",
            "stokes flow",
            "vorticity",
            "流体力学",
        ),
    ),
    (
        "condensed_matter_materials",
        (
            "bloch band",
            "tight-binding",
            "hubbard model",
            "superconductivity",
            "density functional",
            "topological insulator",
            "凝聚态",
        ),
    ),
    (
        "statistical_ml_theory",
        (
            "fokker-planck",
            "langevin",
            "stochastic gradient",
            "random matrix",
            "free energy",
            "partition function",
            "统计物理",
        ),
    ),
    (
        "numerical_scientific_computing",
        (
            "finite element",
            "finite difference",
            "spectral method",
            "runge-kutta",
            "stiff ode",
            "monte carlo",
            "数值求解",
        ),
    ),
)

# Controlled MSC-2020-inspired mathematical branch rules
MATH_BRANCH_RULES: tuple[tuple[str, tuple[str, ...]], ...] = (
    (
        "33_special_functions",
        (
            "bessel",
            "hankel",
            "airy",
            "jacobi-anger",
            "graf addition",
            "gegenbauer",
            "hypergeometric",
            "whittaker",
            "legendre",
            "贝塞尔",
        ),
    ),
    (
        "41_asymptotic_approximations",
        (
            "asymptotic",
            "saddle-point",
            "saddle point",
            "stationary phase",
            "steepest descent",
            "locally monochromatic",
            "locally constant",
            "slowly varying envelope",
            "wkb",
            "coalescing critical",
            "渐近",
            "鞍点",
            "局域单色",
        ),
    ),
    (
        "42_harmonic_analysis",
        (
            "oscillatory",
            "harmonic sum",
            "azimuthal harmonic",
            "angular harmonic",
            "fourier",
            "kronecker delta",
            "谐波",
            "振荡积分",
        ),
    ),
    (
        "35_pde_wave_equations",
        (
            "dirac equation",
            "helmholtz",
            "paraxial",
            "wave packet",
            "hypersurface",
            "completeness",
            "orthogonality",
        ),
    ),
    (
        "15_clifford_spinor_density_algebra",
        (
            "dirac trace",
            "spinor",
            "stokes parameter",
            "density matrix",
            "polarization",
            "fierz",
            "密度矩阵",
            "极化",
        ),
    ),
    (
        "81_operator_perturbative_methods",
        (
            "s-matrix",
            "furry",
            "propagator",
            "proper-time",
            "worldline",
            "resummation",
            "散射矩阵",
        ),
    ),
    (
        "65_numerical_analysis",
        (
            "finite element",
            "finite volume",
            "galerkin",
            "spectral collocation",
            "quadrature",
            "runge-kutta",
            "krylov",
            "preconditioner",
            "monte carlo",
            "数值分析",
        ),
    ),
    (
        "49_variational_optimization",
        (
            "variational",
            "euler-lagrange",
            "lagrange multiplier",
            "convex optimization",
            "gradient flow",
            "adjoint method",
            "变分",
        ),
    ),
)

# Canonical mathematical techniques & their operational templates
TECHNIQUE_RULES: tuple[tuple[str, tuple[str, ...], str, str, str], ...] = (
    (
        "graf_addition_theorem",
        ("graf addition", "graf's addition", "addition theorem for bessel", "gegenbauer addition"),
        "Integral or superposition involving products of displaced/off-axis Bessel or cylindrical wave functions with coupled azimuthal phases",
        "Shifted transverse origins or dual-vortex centers prevent direct azimuthal/radial variable separation",
        "Expands displaced cylindrical Bessel factors around a single reference origin into harmonic sums, decoupling angular integrals into Kronecker deltas",
    ),
    (
        "jacobi_anger_expansion",
        ("jacobi-anger", "jacobi anger", "generating function of bessel"),
        "Exponential of sinusoidal/periodic phase modulation exp(i z sin phi) inside an oscillatory integral",
        "Trigonometric phase in the exponent couples fast carrier oscillations to external integration variables",
        "Converts periodic phase exponentials into discrete harmonic series weighted by first-kind Bessel functions J_n(z)",
    ),
    (
        "stationary_phase_saddle_point",
        ("stationary phase", "saddle-point", "saddle point", "steepest descent", "coalescing critical"),
        "Multi-dimensional or high-frequency oscillatory phase integral with slowly varying or Bessel-weighted amplitude",
        "Rapid phase oscillations cancel numerically and obscure dominant asymptotic scaling near critical/coalescing points",
        "Deforms contour or expands phase around stationary/saddle points to obtain closed-form Gaussian or Airy asymptotic approximations",
    ),
    (
        "locally_monochromatic_approx",
        ("locally monochromatic", "lma", "局域单色"),
        "Scattering amplitude in a many-cycle modulated wave packet with fast carrier frequency and slow pulse envelope",
        "Moderate dimensionless intensity xi ~ O(1) invalidates constant-field LCFA while pulse envelope breaks exact plane-wave periodicity",
        "Separates fast carrier harmonics (via Bessel series) from slow envelope phase integrals while retaining finite-bandwidth harmonic channels",
    ),
    (
        "locally_constant_field_approx",
        ("locally constant", "lcfa", "constant crossed field"),
        "High-intensity external-field transition rate expanded in relative interference phase",
        "Formation length is much shorter than background field wavelength at large intensity parameter xi >> 1",
        "Cubic expansion of phase reduces nonlocal interference integral to local Airy-function rate integrated along trajectory",
    ),
    (
        "wkb_semiclassical",
        ("wkb", "quasiclassical", "semi-classical", "baier-katkov", "radiation integral"),
        "Relativistic wave equation or radiation amplitude in spatially inhomogeneous / focused background fields",
        "Exact Volkov plane-wave eigenstates do not exist in non-plane-wave focused geometries",
        "Constructs trajectory-based semiclassical phase and reduces emission spectra to trajectory radiation integrals",
    ),
    (
        "volkov_furry_picture",
        ("volkov", "furry expansion", "dressed propagator"),
        "Dirac fermion dynamics and S-matrix perturbation series in an intense plane-wave background",
        "Background field coupling cannot be treated as a weak perturbative vertex",
        "Absorbs exact classical plane-wave background into dressed Volkov basis states on lightfront hypersurfaces phi = const",
    ),
    (
        "dirac_trace_stokes_density",
        ("stokes parameter", "density matrix", "dirac trace", "polarization transfer", "密度矩阵", "stokes"),
        "Spin- and polarization-resolved transition probability for mixed/partially polarized fermion and photon states",
        "Coupled spinor products and partial polarization states complicate amplitude-level squaring",
        "Projects spinor bilinears onto 2x2 polarization density matrices and Pauli/Stokes basis vectors before trace evaluation",
    ),
    (
        "fourier_hankel_transform",
        ("hankel transform", "fourier transform", "parseval", "convolution theorem"),
        "Shift-invariant or radially symmetric integral operator over transverse/temporal coordinates",
        "Spatial convolution or differential operators couple integration coordinates",
        "Maps convolution/differential kernels into algebraic products in conjugate spectral or radial-wavenumber space",
    ),
    (
        "resummation_asymptotic_series",
        ("resummation", "borel", "pade", "dyson-schwinger"),
        "Divergent or secular higher-order perturbative expansion at large coupling or long interaction time",
        "Fixed-order truncation breaks down due to radiative loop chains or large secular logarithms",
        "Resums dominant loop/ladder classes into effective dressed propagators or Borel-resummed expressions",
    ),
    (
        "spectral_galerkin_discretization",
        ("spectral method", "chebyshev", "galerkin", "finite element", "weak formulation"),
        "Boundary-value PDE or eigenvalue problem on bounded/periodic geometry",
        "Low-order finite differences require excessive mesh resolution or lose conservation properties",
        "Projects PDE onto orthogonal polynomial or finite-element basis achieving exponential or energy-stable convergence",
    ),
    (
        "adaptive_stiff_ode_integration",
        ("stiff ode", "radau", "bdf", "implicit runge-kutta", "symplectic integrator"),
        "Coupled dynamical system with widely separated timescales or Hamiltonian conservation laws",
        "Explicit fixed-step integrators lose numerical stability or suffer secular energy drift",
        "Applies implicit A-stable or symplectic stepping to preserve stability and long-time phase-space invariants",
    ),
    (
        "importance_quasi_monte_carlo",
        ("monte carlo", "importance sampling", "vegas", "quasi-monte carlo", "sobol"),
        "High-dimensional phase-space or expectation integral with localized peaks",
        "Tensor-product quadrature scales exponentially with dimension (curse of dimensionality)",
        "Adapts sampling density or low-discrepancy sequences to reduce variance to O(N^-1/2) or O(N^-1)",
    ),
)


def classify_text_taxonomy(
    text: str,
    title: str = "",
    *,
    project_root: Path | None = None,
    extra_taxonomy: dict[str, list] | None = None,
) -> dict[str, list[str]]:
    extra = extra_taxonomy if extra_taxonomy is not None else load_project_taxonomy(project_root)
    domain_rules = (*CONTEXT_DOMAIN_RULES, *extra.get("context_domains", ()))
    branch_rules = (*MATH_BRANCH_RULES, *extra.get("math_branches", ()))
    tech_rules = (*TECHNIQUE_RULES, *extra.get("techniques", ()))

    combined = normalize_for_search(f"{title}\n{text}").casefold()
    contexts = list(
        dict.fromkeys(
            domain
            for domain, phrases in domain_rules
            if any(p in combined for p in phrases)
        )
    )
    branches = list(
        dict.fromkeys(
            branch
            for branch, phrases in branch_rules
            if any(p in combined for p in phrases)
        )
    )
    techniques = list(
        dict.fromkeys(
            tech
            for tech, phrases, _, _, _ in tech_rules
            if any(p in combined for p in phrases)
        )
    )
    if not contexts:
        if branches or techniques:
            contexts = ["pure_mathematics"]
        else:
            contexts = ["general_corpus"]
    if not branches:
        branches = ["41_asymptotic_approximations"] if techniques else ["00_general_mathematical_methods"]
    return {
        "context_domains": contexts,
        "math_branches": branches,
        "techniques": techniques,
    }


def _infer_validity_regime(text: str) -> str | None:
    norm = normalize_for_search(text)
    sentences = re.split(r"(?<=[.!?。；])\s+", norm)
    triggers = (
        "xi ~",
        "applicable",
        "breaks down",
        "valid when",
        "validity",
        "many-cycle",
        "hypersurface",
        "phi = const",
        "threshold",
        "region of applicability",
        "适用",
        "近似条件",
    )
    picked = [s.strip() for s in sentences if any(t in s.casefold() for t in triggers)]
    if not picked:
        return None
    joined = " ".join(picked[:2])
    return joined[:360]


def _synthesize_four_tuple(
    section_title: str,
    text: str,
    techniques: list[str],
    *,
    extra_taxonomy: dict[str, list] | None = None,
) -> tuple[str, str, str]:
    all_tech_rules = (*TECHNIQUE_RULES, *(extra_taxonomy or {}).get("techniques", ()))
    by_name = {name: (form, obs, eff) for name, _, form, obs, eff in all_tech_rules}
    forms: list[str] = []
    obstacles: list[str] = []
    effects: list[str] = []
    for tech in techniques[:3]:
        if tech in by_name:
            f, o, e = by_name[tech]
            forms.append(f)
            obstacles.append(o)
            effects.append(e)

    norm = normalize_for_search(text)
    lower = norm.casefold()
    if not forms:
        if "bessel" in lower or "贝塞尔" in lower:
            forms.append("Oscillatory azimuthal/radial integral containing Bessel function kernels")
        elif "integral" in lower or "积分" in lower:
            forms.append("Parametric mathematical integral or operator expression")
        else:
            forms.append(f"Mathematical structure in section '{section_title[:80]}'")
    if not obstacles:
        if "coupled" in lower or "azimuthal" in lower or "耦合" in lower or "涡旋" in lower:
            obstacles.append("Coupled angular/phase coordinates or multi-mode interference terms")
        else:
            obstacles.append("Direct evaluation requires structural simplification or regime assumptions")
    if not effects:
        effects.append("Provides structural representation or analytical relation anchored to source blocks")

    return ("; ".join(forms), "; ".join(obstacles), "; ".join(effects))


def make_card_id(document_id: str, section_id: str) -> str:
    digest = hashlib.sha256(f"{document_id}:{section_id}".encode("utf-8")).hexdigest()[:28]
    return f"card_{digest}"


def extract_section_cards(
    document: dict,
    sections: list[dict],
    blocks: list[dict],
    *,
    project_root: Path | None = None,
) -> list[dict]:
    """Deterministically build objective 4-tuple MethodCards per non-empty section."""
    extra_taxonomy = load_project_taxonomy(project_root)
    block_map = {b["block_id"]: b for b in blocks}
    cards: list[dict] = []
    for sec in sections:
        anchor_ids = [bid for bid in sec.get("child_block_ids", []) if bid in block_map]
        if not anchor_ids:
            continue
        sec_text = "\n".join(block_map[bid]["text"] for bid in anchor_ids)
        if not sec_text.strip():
            continue
        tax = classify_text_taxonomy(
            sec_text,
            title=f"{document['title']} {sec['section_title']}",
            extra_taxonomy=extra_taxonomy,
        )
        m_form, obstacle, effect = _synthesize_four_tuple(
            sec["section_title"],
            sec_text,
            tax["techniques"],
            extra_taxonomy=extra_taxonomy,
        )
        regime = _infer_validity_regime(sec_text)
        card_id = make_card_id(document["document_id"], sec["section_id"])
        cards.append(
            {
                "schema_version": 1,
                "card_id": card_id,
                "document_id": document["document_id"],
                "work_id": document["work_id"],
                "section_id": sec["section_id"],
                "section_title": sec["section_title"],
                "doc_role": sec["doc_role"],
                "origin_kind": "heuristic_index",
                "is_citation_evidence": False,
                "anchor_block_ids": anchor_ids,
                "context_domains": tax["context_domains"],
                "math_branches": tax["math_branches"],
                "techniques": tax["techniques"],
                "mathematical_form": m_form,
                "core_obstacle": obstacle,
                "transformation_effect": effect,
                "validity_regime": regime,
            }
        )
    return cards


def validate_method_card(
    payload: dict,
    valid_documents: dict[str, dict],
    valid_blocks: dict[str, dict],
) -> dict:
    """Validate an explicit MethodCard, rejecting subjective tiers and unanchored claims."""
    if not isinstance(payload, dict):
        raise MathSkillError("Method card must be a JSON object")
    forbidden = FORBIDDEN_SUBJECTIVE_KEYS.intersection(payload.keys())
    if forbidden:
        raise MathSkillError(
            f"Subjective static tier/priority fields {sorted(forbidden)} are unsupported; "
            "use objective context_domains, math_branches, and techniques"
        )
    card_id = validate_id(payload.get("card_id", ""))
    doc_id = validate_id(payload.get("document_id", ""))
    if doc_id not in valid_documents:
        raise MathSkillError(f"Unknown document_id for method card: {doc_id}")
    doc = valid_documents[doc_id]

    anchors = payload.get("anchor_block_ids")
    if not isinstance(anchors, list) or not anchors or not all(isinstance(a, str) for a in anchors):
        raise MathSkillError("Method card requires a non-empty list of anchor_block_ids")
    for bid in anchors:
        if bid not in valid_blocks or valid_blocks[bid]["document_id"] != doc_id:
            raise MathSkillError(f"anchor_block_id {bid} does not belong to document {doc_id}")

    origin = payload.get("origin_kind", "ai_draft")
    if origin not in CARD_ORIGINS:
        raise MathSkillError(
            "Method card origin_kind must be 'ai_draft' or 'heuristic_index'; "
            "derived summaries cannot impersonate 'literature'"
        )
    if payload.get("is_citation_evidence") is True:
        raise MathSkillError("Method card cannot declare is_citation_evidence=True")

    for field in ("mathematical_form", "core_obstacle", "transformation_effect"):
        val = payload.get(field)
        if not isinstance(val, str) or not val.strip():
            raise MathSkillError(f"Method card requires non-empty text field '{field}'")

    def _clean_tags(key: str, allow_empty: bool = False) -> list[str]:
        raw_list = payload.get(key, [])
        if not isinstance(raw_list, list) or not all(isinstance(x, str) and x.strip() for x in raw_list):
            raise MathSkillError(f"Method card '{key}' must be a list of non-empty strings")
        if not allow_empty and not raw_list:
            raise MathSkillError(f"Method card '{key}' must be non-empty")
        return [re.sub(r"\s+", "_", x.strip().casefold()) for x in raw_list]

    context_domains = _clean_tags("context_domains", allow_empty=False)
    math_branches = _clean_tags("math_branches", allow_empty=False)
    techniques = _clean_tags("techniques", allow_empty=True)

    doc_role = payload.get("doc_role") or doc.get("doc_role") or "paper"
    if doc_role not in {"paper", "review", "textbook", "derivation_note"}:
        raise MathSkillError(f"Unsupported doc_role in method card: {doc_role}")

    regime = payload.get("validity_regime")
    if regime is not None and not isinstance(regime, str):
        raise MathSkillError("validity_regime must be string or null")

    section_id = payload.get("section_id")
    if section_id is not None and (not isinstance(section_id, str) or not section_id.strip()):
        raise MathSkillError("section_id must be non-empty string or null")

    return {
        "schema_version": 1,
        "card_id": card_id,
        "document_id": doc_id,
        "work_id": doc["work_id"],
        "section_id": section_id,
        "section_title": str(payload.get("section_title") or doc["title"]).strip(),
        "doc_role": doc_role,
        "origin_kind": origin,
        "is_citation_evidence": False,
        "anchor_block_ids": list(dict.fromkeys(anchors)),
        "context_domains": list(dict.fromkeys(context_domains)),
        "math_branches": list(dict.fromkeys(math_branches)),
        "techniques": list(dict.fromkeys(techniques)),
        "mathematical_form": payload["mathematical_form"].strip(),
        "core_obstacle": payload["core_obstacle"].strip(),
        "transformation_effect": payload["transformation_effect"].strip(),
        "validity_regime": regime.strip() if isinstance(regime, str) and regime.strip() else None,
    }


def card_structural_text(card: dict) -> str:
    """Build de-jargonized problem-agnostic text for Track-2 embedding and FTS."""
    parts = [
        card.get("mathematical_form", ""),
        card.get("core_obstacle", ""),
        card.get("transformation_effect", ""),
        " ".join(t.replace("_", " ") for t in card.get("techniques", [])),
        " ".join(b.replace("_", " ") for b in card.get("math_branches", [])),
    ]
    if card.get("validity_regime"):
        parts.append(card["validity_regime"])
    return " | ".join(p for p in parts if p)
