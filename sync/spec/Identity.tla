----------------------------- MODULE Identity -----------------------------
EXTENDS Naturals, FiniteSets

(*
One registered Folder. A native key identifies a physical object for its
lifetime. The adapter must discard unreliable/reused keys. Zero is the root.
Sibling names are already normalized for the filesystem. No hard links.
*)
CONSTANTS MaxSteps, MaxLive
Names == {"a", "b"}
Kinds == {"file", "dir"}
Node(k, p, n, t, c) == [key |-> k, parent |-> p, name |-> n, kind |-> t, bytes |-> c]
Keys(tree) == {x.key : x \in tree}
Dirs(tree) == {0} \cup Keys({x \in tree : x.kind = "dir"})
At(tree, k) == CHOOSE x \in tree : x.key = k
SameSlot(x, y) == x.name = y.name /\ x.parent = y.parent
Free(tree, p, n) == ~\E x \in tree : x.parent = p /\ x.name = n

VARIABLES disk, base, ids, high, status, root, step
vars == <<disk, base, ids, high, status, root, step>>

(*
base is the last complete observation. ids maps native keys to logical IDs.
A surviving key wins across the entire batch, even if another object has
taken its old slot. Only unmatched files can inherit by slot.
*)
Predecessor(x) ==
    IF x.key \in Keys(base) THEN x.key
    ELSE LET candidates == {y \in base :
                 /\ y.key \notin Keys(disk)
                 /\ x.kind = "file" /\ y.kind = "file"
                 /\ SameSlot(x, y)}
         IN IF candidates = {} THEN 0 ELSE (CHOOSE y \in candidates : TRUE).key

Fresh == {x \in disk : Predecessor(x) = 0}
Resolve(x) ==
    LET k == Predecessor(x)
    IN IF k # 0 THEN ids[k]
       ELSE high + Cardinality({y \in Fresh : y.key <= x.key})

Init ==
    /\ disk = {Node(1, 0, "a", "dir", 0), Node(2, 1, "a", "file", 0)}
    /\ base = disk
    /\ ids = [k \in Keys(base) |-> k]
    /\ high = 2
    /\ root = "original"
    /\ status = "available"
    /\ step = 0

\* The adapter reports the identity at the registered path on each scan.
\* A mismatch latches until explicit intervention outside this model.
RootChange ==
    /\ root' \in {"original", "missing", "other"} \ {root}
    /\ UNCHANGED <<base, disk, high, ids, status>>

Observe ==
    /\ root = "original"
    /\ status # "mismatch"
    /\ status' = "available"
    /\ base' = disk
    /\ ids' = [k \in Keys(disk) |-> Resolve(At(disk, k))]
    /\ high' = high + Cardinality(Fresh)
    /\ UNCHANGED <<disk, root>>

RejectRoot ==
    /\ status # "mismatch"
    /\ root # "original"
    /\ status' = IF root = "missing" THEN "unavailable" ELSE "mismatch"
    /\ UNCHANGED <<base, ids, high, disk, root>>

(*
Environment actions may occur repeatedly between observations. No mutation
history is passed to Observe. One fresh native key per physical creation.
*)
Change(tree) ==
    /\ disk' = tree
    /\ UNCHANGED <<base, ids, high, status, root>>

Create ==
    /\ Cardinality(disk) < MaxLive
    /\ \E p \in Dirs(disk), n \in Names, t \in Kinds :
        /\ Free(disk, p, n)
        /\ Change(disk \cup {Node(step + 3, p, n, t, 0)})

Copy(x) ==
    /\ x.kind = "file" /\ Cardinality(disk) < MaxLive
    /\ \E p \in Dirs(disk), n \in Names :
        /\ Free(disk, p, n)
        /\ Change(disk \cup {[x EXCEPT !.key = step + 3, !.parent = p, !.name = n]})

Delete(x) ==
    /\ ~\E child \in disk : child.parent = x.key
    /\ Change(disk \ {x})

Write(x) ==
    /\ x.kind = "file"
    /\ \E k \in {x.key, step + 3} :
        Change((disk \ {x}) \cup {[x EXCEPT !.key = k, !.bytes = 1 - @]})

RECURSIVE Above(_, _)
Above(tree, k) ==
    IF k = 0 THEN {} ELSE {k} \cup Above(tree, At(tree, k).parent)

Move(x) ==
    \E p \in Dirs(disk), n \in Names :
        /\ Free(disk, p, n)
        /\ x.key \notin Above(disk, p)
        /\ Change((disk \ {x}) \cup {[x EXCEPT !.parent = p, !.name = n]})

Swap(x, y) ==
    /\ x.key < y.key /\ x.kind = "file" /\ y.kind = "file"
    /\ Change((disk \ {x, y}) \cup
              {[x EXCEPT !.parent = y.parent, !.name = y.name],
               [y EXCEPT !.parent = x.parent, !.name = x.name]})

Next ==
    \/ /\ step < MaxSteps
       /\ step' = step + 1
       /\ \/ Observe
          \/ RootChange
          \/ RejectRoot
          \/ Create
          \/ \E x \in disk :
               \/ Delete(x) \/ Write(x) \/ Move(x) \/ Copy(x)
               \/ \E y \in disk : Swap(x, y)
    \/ /\ step = MaxSteps /\ UNCHANGED vars

Spec == Init /\ [][Next]_vars

\* State invariants and independent checks of committed transitions.
RECURSIVE ReachesRoot(_, _, _)
ReachesRoot(tree, k, seen) ==
    IF k = 0 THEN TRUE
    ELSE IF k \in seen \/ k \notin Keys(tree) THEN FALSE
    ELSE ReachesRoot(tree, At(tree,k).parent, seen \cup {k})

ValidTree ==
    \A x \in base :
        /\ x.kind \in Kinds /\ x.parent \in Dirs(base)
        /\ ReachesRoot(base, x.key, {})
        /\ \A y \in base : SameSlot(x,y) => x = y

UniqueIds ==
    /\ DOMAIN ids = Keys(base)
    /\ \A k \in DOMAIN ids : ids[k] \in 1..high
    /\ Cardinality({ids[k] : k \in DOMAIN ids}) = Cardinality(base)

\* Includes edits, moves, swaps, and every descendant of a moved directory.
Continuity == [][
    \A k \in (DOMAIN ids \cap DOMAIN ids') : ids'[k] = ids[k]
]_vars

\* Inheritance is allowed only at a vacated file slot. Tests both directions.
SlotContinuity == [][
    \A a \in base, b \in base' :
        a.key # b.key =>
          ((ids[a.key] = ids'[b.key]) <=>
             ( /\ a.key \notin Keys(base') /\ b.key \notin Keys(base)
               /\ a.kind = "file" /\ b.kind = "file"
               /\ SameSlot(a, b) ))
]_vars

NoResurrection == [][
    /\ high' >= high
    /\ \A k \in DOMAIN ids' :
        ids'[k] <= high => \E j \in DOMAIN ids : ids[j] = ids'[k]
]_vars

RootProtection == [][
    /\ (root # "original" => UNCHANGED <<base, ids, high>>)
    /\ (status' # "available" => UNCHANGED <<base, ids, high>>)
    /\ (status = "mismatch" => status' = "mismatch")
]_vars

\* A copy alongside its source at a previously unoccupied location is new.
CopyIsNew == [][
    \A x \in base' :
        ( /\ x.key \notin Keys(base) /\ x.kind = "file"
          /\ Free(base, x.parent, x.name)
          /\ \E y \in base \cap base' : y.kind = "file" /\ y.bytes = x.bytes )
        => ids'[x.key] > high
]_vars

Idempotence == [][base = base' => UNCHANGED <<ids, high>>]_vars
=============================================================================
