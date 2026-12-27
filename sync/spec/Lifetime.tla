------------------------------- MODULE Lifetime -------------------------------
EXTENDS Naturals, FiniteSets

\* One cached Folder. A lost socket stays attached until the daemon detects it.
Clients == {"editor", "preview"}
VARIABLES pinned, live, attached, workers, cache
vars == <<pinned, live, attached, workers, cache>>
Init == /\ pinned = FALSE /\ live = {} /\ attached = {}
        /\ workers = 0 /\ cache = 0

Subscribe(c) ==
    /\ c \notin attached
    /\ live' = live \cup {c}
    /\ attached' = attached \cup {c}
    /\ workers' = IF workers = 0 THEN workers + 1 ELSE workers
    /\ UNCHANGED <<pinned, cache>>

Disconnect(c) ==
    /\ c \in live
    /\ live' = live \ {c}
    /\ UNCHANGED <<pinned, attached, workers, cache>>

Reap(c) ==
    /\ c \in attached \ live
    /\ attached' = attached \ {c}
    /\ workers' = IF pinned \/ attached' # {} THEN workers ELSE workers - 1
    /\ UNCHANGED <<live, pinned, cache>>

Promote ==
    /\ pinned' = TRUE /\ workers' = 1
    /\ UNCHANGED <<live, attached, cache>>

Restart ==
    /\ live' = {} /\ attached' = {}
    /\ workers' = IF pinned THEN 1 ELSE 0
    /\ UNCHANGED <<cache, pinned>>

Commit ==
    /\ workers = 1 /\ cache < 2
    /\ cache' = cache + 1
    /\ UNCHANGED <<live, attached, workers, pinned>>

Next == Promote \/ Restart \/ Commit
        \/ \E c \in Clients : Subscribe(c) \/ Disconnect(c) \/ Reap(c)
Spec == Init /\ [][Next]_vars /\ \A c \in Clients : WF_vars(Reap(c))

Shared == live \subseteq attached /\ attached \subseteq Clients
          /\ workers = (IF pinned \/ attached # {} THEN 1 ELSE 0)
KeepCache == [][cache' # cache => Commit]_vars
KeepPin == [][pinned => pinned']_vars
Idle == (<>[](~pinned /\ live = {})) => <>[](workers = 0)
===============================================================================
