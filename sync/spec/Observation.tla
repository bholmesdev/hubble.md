---------------------------- MODULE Observation ----------------------------
CONSTANTS Periodic, MovesOnly

(*
One Folder with two independently readable paths. Each value stands for
absence or a native object and its content revision. A single serialized
observer owns the index. Only the observer sees watcher hints.
*)
Paths == {"a", "b"}
Values == {"absent", "x0", "x1", "y"}
Key(v) == IF v \in {"x0", "x1"} THEN "x" ELSE v
Consistent(t) == t["a"] = "absent" \/ Key(t["a"]) # Key(t["b"])
Trees == {t \in [Paths -> Values] : Consistent(t)}
Empty == [p \in Paths |-> "absent"]
Roots == {"original", "missing", "other"}

VARIABLES disk, root, settled, index, paused, dirty, phase, pending, sample, scope
vars == <<disk, root, settled, index, paused, dirty, phase, pending, sample, scope>>
env == <<disk, root, settled>>
scan == <<phase, pending, sample, scope>>
durable == <<index, paused>>

Idle == phase = "idle" /\ pending = {} /\ sample = Empty /\ scope = {}
ResetScan == phase' = "idle" /\ pending' = {} /\ sample' = Empty /\ scope' = {}
Init ==
    /\ disk = [p \in Paths |-> IF p = "a" THEN "x0" ELSE "absent"]
    /\ root = "original" /\ settled = FALSE
    /\ index = disk /\ paused = FALSE /\ dirty = {}
    /\ Idle

\* Arbitrary changes between reads include an atomic move from b to a.
\* Allow every notification to be lost, including the last one.
Mutate ==
    /\ ~settled
    /\ IF MovesOnly THEN disk' = [a |-> disk["b"], b |-> disk["a"]]
                    ELSE disk' \in Trees \ {disk}
    /\ dirty' \in {Paths, dirty}
    /\ UNCHANGED <<root, settled, durable, scan>>

ChangeRoot ==
    /\ ~settled
    /\ root' \in Roots \ {root}
    /\ UNCHANGED <<disk, settled, dirty, durable, scan>>

\* An optional environmental promise. No further writes, outages or aborts.
\* The observer cannot inspect this flag. Delayed hints may still arrive.
Settle ==
    /\ ~settled /\ ~paused /\ root = "original"
    /\ settled' = TRUE
    /\ UNCHANGED <<disk, root, durable, dirty, scan>>

\* Hints may be late, imprecise, or absent. Paths also represents overflow.
Hint ==
    /\ \E hints \in SUBSET Paths : dirty' = dirty \cup hints
    /\ UNCHANGED <<env, durable, scan>>

\* A deadline independent of traffic. A pending sweep survives later hints.
Tick ==
    /\ Periodic /\ dirty # Paths /\ dirty' = Paths
    /\ UNCHANGED <<env, durable, scan>>

\* A failed read or interruption before commit throws away all staged work.
Interrupt ==
    /\ ~settled /\ phase # "idle"
    /\ ResetScan /\ dirty' = Paths
    /\ UNCHANGED <<env, durable>>

Start ==
    /\ ~paused /\ phase = "idle" /\ root = "original" /\ dirty # {}
    /\ phase' = "collect" /\ pending' = dirty /\ scope' = dirty
    /\ sample' = index /\ dirty' = {}
    /\ UNCHANGED <<env, durable>>

RejectRoot ==
    /\ ~paused /\ root # "original"
    /\ paused' = (root = "other")
    /\ ResetScan /\ dirty' = Paths
    /\ UNCHANGED <<index, env>>

Read(p) ==
    /\ p \in pending
    /\ phase = "collect"
    /\ sample' = [sample EXCEPT ![p] = disk[p]]
    /\ pending' = pending \ {p}
    /\ UNCHANGED <<env, durable, phase, scope, dirty>>

Retry ==
    /\ ResetScan /\ dirty' = Paths
    /\ UNCHANGED <<env, durable>>

\* Only an existing object in its original slot can be patched. Any
\* structural uncertainty discards the patch and requests a full sweep.
StableSlots ==
    \A p \in scope : index[p] # "absent" /\ Key(sample[p]) = Key(index[p])

Validate ==
    /\ phase = "collect" /\ pending = {}
    /\ IF Consistent(sample) /\ (scope = Paths \/ StableSlots)
       THEN /\ phase' = "validate" /\ pending' = scope
            /\ UNCHANGED <<env, durable, sample, scope, dirty>>
       ELSE Retry

\* Recheck metadata, one path at a time. This reduces torn observations
\* without assuming that a real filesystem supplies atomic directory scans.
Recheck(p) ==
    /\ phase = "validate" /\ p \in pending
    /\ IF sample[p] = disk[p]
       THEN /\ pending' = pending \ {p}
            /\ UNCHANGED <<env, durable, phase, sample, scope, dirty>>
       ELSE Retry

Commit ==
    /\ phase = "validate" /\ pending = {}
    /\ index' = sample /\ ResetScan
    /\ UNCHANGED <<env, paused, dirty>>

Advance ==
    /\ root = "original" /\ ~paused
    /\ (Validate \/ Commit \/ \E p \in Paths : Read(p) \/ Recheck(p))

Work == Start \/ Advance \/ RejectRoot
Next == Mutate \/ ChangeRoot \/ Hint \/ Interrupt \/ Settle \/ Tick \/ Work
Spec == Init /\ [][Next]_vars /\ WF_vars(Work) /\ WF_vars(Tick)

IndexValid == index \in Trees
CompleteBatch == [][
    index' # index =>
        (phase = "validate" /\ pending = {} /\ index' = sample)
]_vars
ProtectRoot == [][
    /\ ((root # "original" \/ paused) => index' = index)
    /\ (paused => paused')
]_vars
KeepHints == [][phase # "idle" => dirty \subseteq dirty']_vars
PatchSafety == [][
    (index' # index /\ scope # Paths) =>
        /\ StableSlots
        /\ \A p \in Paths \ scope : index'[p] = index[p]
]_vars
Escalate == [][
    (phase = "collect" /\ pending = {} /\ scope # Paths /\ ~StableSlots) =>
        (phase' = phase \/ (phase' = "idle" /\ dirty' = Paths /\ index' = index))
]_vars
Convergence == (<>settled) => <>[](index = disk)

\* Deliberately too strong for path-by-path reads. See MovesOnly.cfg.
NeverEmpty == index # Empty
=============================================================================
