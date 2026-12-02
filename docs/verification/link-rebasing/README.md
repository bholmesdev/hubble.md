# Link rebasing proof of concept

The Bend model proves that a relative link can keep reaching its intended
destination when its source folder, target, or both change location.
Production continues to use the existing TypeScript implementation.

## Laws

`LAWS.bend` states four universally quantified claims:

- **Source moves:** resolve the old link, rebase that destination from the new
  source folder, and resolve again. The destination is unchanged.
- **Target moves:** resolve the old link, apply any supplied path-move function
  to its destination, and rebase from the existing source folder. The link reaches
  the moved destination.
- **Both move:** apply that same rule from any new source folder. A caller
  supplies the path-move function; the proof works for every such function.
- **Common ancestor:** if the source and target share an ancestor, climb one
  level per remaining source segment and descend through the remaining target
  segments. The link reaches the target. This proves the arithmetic behind
  Hubble's common-prefix subtraction, even if the selected ancestor is not the
  deepest common ancestor.

The source always means the **containing folder**, not the Markdown File.
Moving the target preserves its identity, not its former absolute path:

```text
resolve(newSourceFolder, rewrittenLink)
    = new location of the original target
```

## Model and proof boundary

`paths.bend` represents normalized paths as a root and a sequence of segment
IDs. `Relative{up, down}` represents `up` occurrences of `..`, followed by a
route descending through `down`. `resolve` independently interprets those steps.
`PROOF.bend` proves the laws by structural induction on paths, without a depth
bound, test enumeration, foreign functions, unsafe definitions, or unproved
assumptions in these files.

The executable `rebase` chooses the workspace root as its common ancestor. It
can emit longer links than Hubble. The `common_ancestor` law also proves the
shorter construction after a shared prefix has been removed. This experiment
does not prove Hubble's prefix finder, string adapters, or move-map selection.

Assumptions and exclusions:

- All paths share one root and use exact segment identity. Segment IDs abstract
  over normalized names; case folding, drive letters, and URI decoding are outside
  the proof.
- Inputs have already been split into path segments. Markdown recognition,
  escaping, query/fragment parsing, and wiki links are outside the proof.
- The filesystem is not modeled: symlinks, existence, permissions, and changes
  between reading and writing are outside the proof.
- `resolve` clamps excess parent steps at the modeled root. Application callers
  should reject workspace-escaping inputs before using this model.
- The current TypeScript implementation and Bend's JavaScript compiler are not
  proved equivalent to the model. The executable comparison below provides
  bounded evidence about that connection.

## Reproduce

Verified with Bun, Bend **2.0.40** at commit
`6180be5b21c4af6895395b27ad3cde026909364e`, and Lean **4.34.0**.
The first `--verdict` run builds Bend's kernel and requires that Lean version's
`lean` and `leanc` on `PATH` (or a built kernel supplied through `BENDTT`).

From the repository root, clone the tool outside the repository and pin it:

```sh
git clone https://github.com/bendlang/bend.git /tmp/hubble-bend-poc
git -C /tmp/hubble-bend-poc checkout 6180be5b21c4af6895395b27ad3cde026909364e
bun /tmp/hubble-bend-poc/bend2/main.ts docs/verification/link-rebasing/PROOF.bend --verdict
```

Expected: `ALL PROOFS CHECK`. `--verdict` adds BendTT kernel checking to Bend's
ordinary checker; a plain `--check-only` pass is a weaker check. The upstream
guide describes the kernel in
[Laws and Proofs](https://github.com/bendlang/bend/blob/6180be5b21c4af6895395b27ad3cde026909364e/guide/GUIDE.md#laws-and-proofs).

Compile the model and compare it with Hubble's actual exported rewrite function:

```sh
bun /tmp/hubble-bend-poc/bend2/main.ts docs/verification/link-rebasing/paths.bend -o /tmp/hubble-link-paths.mjs
bun docs/verification/link-rebasing/compare.ts /tmp/hubble-link-paths.mjs
```

The comparison uses 15 folder paths up to three levels deep. It checks 225
compiled-model source/target pairs, including shared-prefix subtraction, and
6,750 production source-only or target-only cases. The latter also check that
a query and fragment survive. These finite checks are tests, not proofs.

## Regression found before the rebasing fix

This probe exercises the simultaneous-move case below. It failed before the
rebasing fix and now passes:

```sh
bun docs/verification/link-rebasing/compare.ts /tmp/hubble-link-paths.mjs --both
```

| Item | Before | After |
| --- | --- | --- |
| Source | `/workspace/a/source.md` | `/workspace/b/deep/source.md` |
| Target | `/workspace/a/target.md` | `/workspace/c/target.md` |
| Link | `target.md` | Should become `../../c/target.md` |

At the failing-test baseline (`74e74e9a`), Hubble emitted
`../../../c/target.md`, resolving to `/c/target.md`. `rewriteMovedLinks` first
rewrote the target relative to the new source folder, then passed that result
through source rebasing using the old source folder. The second pass interpreted
an already-rebased path in the wrong folder.

The model's `both_move` law passed while the production example failed. The
distinction is why proving a model alone cannot establish correctness of an
existing implementation. The production fix resolves each original destination
once; fast-check regression tests now cover path structure and realistic names.
