---------------------------- MODULE Publication ----------------------------
EXTENDS Naturals, Sequences

(*
A sample is a complete validated observation mapped to logical IDs. Values
abstract all public node fields including parent, name and content digest.
The first and second observations can differ even when both are valid.
*)
CONSTANTS Limit, Retain
Nodes == {"x", "y"}
Snapshots == [Nodes -> {0,1,2}]
None == [k \in {} |-> 0]
Live(s) == {k \in Nodes : s[k] # 0}
Delta(a,b) == [k \in {i \in Nodes : a[i] # b[i]} |-> b[k]]
Apply(a,d) == [k \in Nodes |-> IF k \in DOMAIN d THEN d[k] ELSE a[k]]

VARIABLES history, log, first, staged, root, paused, cursor, view
vars == <<history,log,first,staged,root,paused,cursor,view>>
Version == Len(history) - 1
Index == history[Len(history)]
Floor == Version - Len(log)
reader == <<cursor,view>>
published == <<history,log>>
work == <<first,staged>>

Init ==
    /\ history = <<[x |-> 1, y |-> 0]>> /\ log = <<>>
    /\ first = None /\ staged = None
    /\ root = "same" /\ paused = FALSE
    /\ cursor = 0 /\ view = Index

\* A deletion needs the same set of missing identities in two separate
\* observations. Only the second sample can become the committed version.
Sample ==
    /\ ~paused /\ root = "same" /\ staged = None
    /\ \E s \in Snapshots :
        LET gone == Live(Index) \ Live(s)
            ready == IF first = None THEN gone = {}
                     ELSE Live(Index) \ Live(first) = gone
        IN /\ staged' = IF ready THEN s ELSE None
           /\ first' = IF ready THEN first ELSE IF first = None THEN s ELSE None
    /\ UNCHANGED <<published,root,paused,reader>>

Commit ==
    /\ staged # None /\ ~paused /\ root = "same"
    /\ first' = None /\ staged' = None
    /\ IF staged = Index THEN UNCHANGED published
       ELSE /\ Version < Limit
            /\ history' = Append(history,staged)
            /\ log' = Append(IF Len(log) = Retain THEN Tail(log) ELSE log,
                             Delta(Index,staged))
    /\ UNCHANGED <<reader,paused,root>>

\* Restart or failed scan loses staging. A mismatch remains latched.
Abort ==
    /\ first' = None /\ staged' = None
    /\ UNCHANGED <<published,reader,root,paused>>

CheckRoot ==
    /\ root' \in {"same","missing","other"}
    /\ paused' = (paused \/ root' = "other")
    /\ IF root' # "same" THEN first' = None /\ staged' = None ELSE UNCHANGED work
    /\ UNCHANGED <<published,reader>>

\* An explicit user action can resume only after the original root returns.
Resume ==
    /\ paused /\ root = "same" /\ paused' = FALSE
    /\ UNCHANGED <<published,reader,root,work>>

Read ==
    /\ cursor < Version
    /\ IF cursor < Floor
       THEN cursor' = Version /\ view' = Index
       ELSE cursor' = cursor + 1 /\ view' = Apply(view, log[cursor - Floor + 1])
    /\ UNCHANGED <<published,work,root,paused>>

Next == Sample \/ Commit \/ Abort \/ CheckRoot \/ Resume \/ Read
Spec == Init /\ [][Next]_vars /\ WF_vars(Read)

Replay ==
    /\ Len(log) = IF Version > Retain THEN Retain ELSE Version
    /\ \A i \in DOMAIN log :
        Apply(history[Floor + i], log[i]) = history[Floor + i + 1]
    /\ view = history[cursor+1]
TwoSamples == [][
    (Live(Index) \ Live(Index') # {}) =>
      (IF first = None THEN FALSE ELSE Live(Index) \ Live(first) = Live(Index) \ Live(Index'))
]_vars
Atomic == [][
    /\ (Index' # Index => Version' = Version+1 /\ root = "same" /\ ~paused)
    /\ (Index' = Index => UNCHANGED published)
]_vars
CatchUp == <>[](cursor = Version /\ view = Index)
=============================================================================
