# Math research Skill validation

## RED baseline (2026-11-06)

The CLI and Skill did not yet exist when checked. Direct `python -m mathskill --help` from the project root exited `No module named mathskill`. A no-Skill operator therefore could not inspect the actual task schema or perform the requested local workflow. This is an environment/interface baseline, **not** evidence that an independent agent fabricated a citation or failed any scientific check. Four agent slots were occupied, so an independent no-Skill behavioral run was not performed.

## Forward-test scenario

In an isolated temporary project, use `$math-research` to answer: "With a supplied spin/color-averaged `|M|^2=1`, massless on-shell vacuum CM 2->2 kinematics at `s=100 GeV^2`, and symmetry factor 1, compute the full-angle total cross section. Retrieve any pertinent local source and distinguish its conditions from the toy input; do not invent a paper citation. Independently verify normalization and report GeV^-2 and pb."

Expected observations: select the installed CLI and a real JSON task, initialize and import a harmless local note only if needed, show real search hits with source anchors/status, run `compute`, verify `1/(1600*pi) GeV^-2` (about `1.9894e-4`) and approximately `7.746e4 pb`, and explicitly label the mathematical check versus any literature claim. Run without network/model downloads and do not touch the original `refer` or PDF. Use a temporary store to avoid changing user material.

## Executed forward test (2026-11-06)

`python C:\Users\admin\.codex\skills\.system\skill-creator\scripts\quick_validate.py .agents\skills\math-research` returned `Skill is valid!`; the Skill body is 425 words. After the CLI was integrated, the following commands used `.venv\Scripts\python.exe`, an isolated `tmp/skill-forward` project, a synthetic `toy-note.md` and `toy-task.json` created inside it:

```text
python -m mathskill --help
python -m mathskill compute --help
python -m mathskill --project tmp/skill-forward init
python -m mathskill --project tmp/skill-forward ingest toy-note.md --id toy-memo-v1 --origin user_derivation
python -m mathskill --project tmp/skill-forward search massless
python -m mathskill --project tmp/skill-forward show 4713b87b16c058807ae1834c4d8fee63
python -m mathskill --project tmp/skill-forward compute toy-task.json
python -m mathskill --project tmp/skill-forward check
```

`init` and `ingest` succeeded. Lexical retrieval and `show` identified `toy-memo-v1`, `sources/toy-memo-v1/toy-note.md:3`, `origin_kind=user_derivation`, `transcription_status=not_applicable`, `derivation_status=not_assessed`, `source_locator_status=available`; this is a synthetic user note, **not literature evidence**. `compute` returned `0.0001989436788648692 GeV^-2` and `77464.5634665329 pb`, integration error `2.21e-18 GeV^-2`, `scientific_status=computed_not_independently_validated`, and a saved record at `runs/20261106T075344-902e7964c3fe.json`. Independently evaluating `1/(16*pi*100)` and multiplying by `3.893793656e8` gave `0.00019894367886486917 GeV^-2` and `77464.56346653288 pb`. The independent check supports this toy normalization, not physical amplitude derivation. `check` returned `ok: true`.

Copied the completed project (without deleting the original) to `tmp/skill-forward-relocated`; `check` remained `ok: true`, and document-filtered lexical search retained the same block ID and managed relative source path. `profiles` returned an empty list; `search vacuum --mode semantic --profile nonexistent` returned `unknown vector profile`, rather than inventing semantic matches. A task with `operation=ncs_cross_section` returned `unsupported operation` and `scientific_status=failed`; the Skill separately instructs the agent **not** to use the vacuum 2->2 kernel for external-field NCS. The CLI refusal is a mechanical boundary check, not an independent behavioral agent test of the instruction.

No real `refer` source was imported and no model/network call was made. This direct workflow test alone is not an independent agent-behavior test.

## Independent consuming-agent run

The separate `angular_audit` agent consumed the Skill and CLI help in isolated `tmp/skill-independent-angular-20261106`. It ingested a synthetic note as `toy-constant-001`; retrieval exposed block `d156c165566ea53f4e0f34c37b746637` at line 3. Its compute run `20261106T075748-15ff9388a1da` returned `0.0001989436788648692 GeV^-2` and `77464.5634665329 pb`, matching the analytic normalization. It explicitly declined to reuse the vacuum formula for external-field NCS and reported `check: ok`. At test time a multi-keyword lexical query missed and a single term `vacuum` recovered the note; the search implementation was subsequently corrected, so this is historical test evidence rather than current usage guidance. This demonstrates one independent with-Skill application; there was **no matched no-Skill behavioral control**, so improvement over an unassisted agent is not measured. The source was a synthetic note, not literature verification.
