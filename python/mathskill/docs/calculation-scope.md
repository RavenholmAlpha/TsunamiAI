# 计算范围与输入约定

`MATHSKILL` 是可扩展的受限数学与理论物理计算内核，不是任意公式/反应过程的自动证明器。所有表达式均通过安全 AST 构造，严禁执行任意 Python 代码或直接执行原文献 LaTeX。

## 1. 数域与符号假设（`domain`、`symbols`、`parameters`）

- **`domain`**：可选 `"real"`（默认，严格拦截隐式复数与实数分支越界）或 `"complex"`（显式开启复数域，开放虚数单位 `I`、复数相位、复数值积分及矩阵/旋量代数）。
- **`symbols`**：形如 `{"r": {"positive": true}, "n": {"integer": true}, "z": {"complex": true}}`。支持假设：`real`、`complex`、`positive`、`negative`、`nonnegative`、`nonpositive`、`integer`、`even`、`odd`、`rational`、`nonzero`。
- **`parameters`**：有限实数映射；在 `domain="complex"` 下还支持复数参数对象 `{"z0": {"re": 1.0, "im": -0.5}}`。
- **常量与无穷限**：表达式内支持 `pi`、`E`、`EulerGamma`（及复数域下的 `I`）；积分与级数上下限支持 `"-oo"`、`"oo"`。
- **受控符号幂**：除有限数值幂（$|e| \le 64$）外，支持有界符号指数（实数域下要求整数指数如 `(-1)**n`、`r**l` 或正底数；复数域下支持一般有界符号幂），继续拦截指数塔炸弹（如 `2**64**64`）。

## 2. 内置通用特殊函数库

| 类别 | 支持函数签名 | 说明 |
| --- | --- | --- |
| 初等与双曲函数 | `sin, cos, tan, cot, sec, csc, asin, acos, atan, atan2(y,x), sinh, cosh, tanh, asinh, acosh, atanh, exp, log, sqrt, Abs, sign` | 自动记录分母、对数与根式定义域条件 |
| 复分析投影 | `re(z), im(z), conjugate(z), arg(z)` | 实部、虚部、复共轭与辐角 |
| 贝塞尔、汉克尔与艾里函数 | `besselj(nu,z), bessely(nu,z), besseli(nu,z), besselk(nu,z), hankel1(nu,z), hankel2(nu,z), jn(n,z), yn(n,z), airyai(z), airybi(z), airyaiprime(z), airybiprime(z)` | 柱函数 $J_\nu, Y_\nu, I_\nu, K_\nu$、汉克尔函数 $H_\nu^{(1,2)}$（需 `complex`）、球贝塞尔 $j_n, y_n$ 及艾里函数 $\mathrm{Ai}, \mathrm{Bi}$ |
| 正交多项式与波模基函数 | `laguerre(n,x), assoc_laguerre(p,alpha,x), hermite(n,x), legendre(l,x), assoc_legendre(l,m,x), chebyshevt(n,x), chebyshevu(n,x), gegenbauer(n,alpha,x), jacobi(n,a,b,x), Ynm(l,m,theta,phi), lg_mode_radial(p,l,r,w)` | 含广义拉盖尔多项式 $L_p^\alpha(x)$、球谐函数 $Y_\ell^m$（与 SciPy Condon-Shortley 相位一致）及二维极坐标标准归一化拉盖尔-高斯径向波函数 `lg_mode_radial` |
| 伽马、超几何、误差与特殊积分 | `gamma, loggamma, digamma, polygamma(n,z), beta(a,b), factorial(n), binomial(n,k), hyper1f1(a,b,z), hyper2f1(a,b,c,z), erf, erfc, erfi, Ei, Si, Ci, fresnels, fresnelc, KroneckerDelta(i,j), Heaviside(x)` | 合流超几何 ${}_1F_1$、高斯超几何 ${}_2F_1$、菲涅耳/正余弦积分及克罗内克 $\delta$ |

## 3. 支持的计算操作（`operation`）

| operation | 主要字段 | 能力与限制 |
| --- | --- | --- |
| `simplify` | `expression`, 可选 `domain` | 标量与特殊函数化简（含 `besselsimp` 递推化简） |
| `differentiate` | `expression`, `variable`, `order`(1..10) | 符号高阶求导 |
| `integrate` | `expression`, 单步 `variable`+`limits` 或多维 `integrations: [{variable, limits}]` | 支持不定积分、无穷区间（`["0", "oo"]`、`["-oo", "oo"]`）、1..4 维累次积分；内置 $2\pi$ 周期方位角 Jacobi-Anger / 贝塞尔生成函数解析约化器 |
| `numeric_integral` | `expression`, 单步 `variable`+`bounds` 或 1..3 维 `integrations: [{variable, bounds}]` | 基于 `scipy.special` + `numpy`，支持复数值被积函数（拆实虚部独立报告误差）、无穷区间及高阶 `besselj` 零点自动分段求积 |
| `integral_transform` | `transform` (`fourier`, `inverse_fourier`, `hankel`, `laplace`, `mellin`, `plane_wave_delta`, `graf_addition_expand`) | 通用积分变换、全时空平面波 $\int e^{iKx}dx \to 2\pi\delta(K)$ 守恒律提取、以及离轴/双中心贝塞尔 Graf 加法定理截断级数展开 |
| `series_sum` | `expression`, `variable`, `limits` | 有限或无穷离散级数求和（内置 `KroneckerDelta` 精确坍缩与 `SymPy` 级数求和） |
| `matrix_algebra` | `target`, 可选 `vectors`, `matrices`, `pauli_basis`, `dirac_basis` | 通用 $M\times N$（$\le 16\times 16$）符号/复矩阵与列向量/旋量代数：支持 `dagger, transpose, conjugate, dirac_bar, trace, det, inv, commutator, anticommutator, kron, inner`；使用 `dirac_basis` 须显式声明 `representation`（`dirac_standard` / `weyl_chiral`）与 `metric`（`(+,-,-,-)` / `(-,+,+,+)`） |
| `dirac_trace` | `metric`, `factors`, 可选 `four_vectors`, `indices`, `dot_rules` | 表象无关的 4 维协变 Clifford/Dirac 迹（支持 `slash(p)`, `gamma_up(mu)`, `gamma_down(mu)`, `gamma5`），直接输出 `dot(p, q)` 与 `eps(a,b,c,d)` 并在内部自动与 $4\times 4$ 矩阵迹交叉核验 |
| `equivalence` | `left`, `right`, 可选 `domain` | 定义域条件敏感等价检查；返回 `proven_equal` 或 `unknown` |
| `two_body_cross_section` | `s`, `masses`, `matrix_element_squared`, `spin_color_averaged_summed`, `symmetry_factor` | 受限真空、在壳、质心系、方位对称 `2->2` 两体截面核（严禁静默用于外场 NCS 或多体过程） |

## 4. 两体截面与科学边界

在自然单位下，真空、在壳、质心系、方位角对称的两体末态使用：

```text
d sigma / d cos(theta) = symmetry_factor * (p_out / p_in) * |M|^2 / (32*pi*s)
p(a,b) = sqrt((s-(m_a+m_b)^2)*(s-(m_a-m_b)^2)) / (2*sqrt(s))
1 GeV^-2 = 3.893793656e8 pb
```

不包含由拉氏量自动生成费曼图振幅、圈图紫外重整化或红外/共线发散自动相消。外场强场 QED / 涡旋场问题应通过上述通用的 `matrix_algebra`（旋量流收缩）、`dirac_trace`（极化密度矩阵求迹）、`integral_transform`（平面波 $\delta$ 与 Graf 展开）、`integrate` / `numeric_integral`（方位角 Jacobi-Anger 与径向 Bessel/Laguerre 积分）分步组合推导并独立交叉核对。

所有成功执行仍标为 `computed_not_independently_validated`；数值积分误差为算法估计值而非严格数学上界。
