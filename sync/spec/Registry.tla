----------------------------- MODULE Registry -----------------------------
EXTENDS Naturals, FiniteSets

\* Two overlapping directories. "alias" is another spelling of the parent.
CONSTANT MaxFolders, MaxGeneration
Paths == {"parent","alias","child"}
Canonical(p) == IF p = "alias" THEN "parent" ELSE p
Workers == {1,2}
Record(id,g) == [id |-> id, generation |-> g]
Absent == Record(0,0)

VARIABLES registry, issued, ticket
vars == <<registry,issued,ticket>>
Init ==
    /\ issued = 0
    /\ registry = [r \in {"parent","child"} |-> Absent]
    /\ ticket = [w \in Workers |-> Absent]

Register(r) ==
    /\ registry[r] = Absent /\ issued < MaxFolders
    /\ issued' = issued + 1
    /\ registry' = [registry EXCEPT ![r] = Record(issued',0)]
    /\ UNCHANGED ticket

Forget(r) ==
    /\ registry[r] # Absent
    /\ registry' = [registry EXCEPT ![r] = Absent]
    /\ UNCHANGED <<issued,ticket>>

Begin(w,r) ==
    /\ ticket[w] = Absent /\ registry[r] # Absent
    /\ ticket' = [ticket EXCEPT ![w] = registry[r]]
    /\ UNCHANGED <<registry,issued>>

\* A process can finish after a competing scan or a forget/re-register.
Finish(w) ==
    /\ ticket[w] # Absent
    /\ ticket[w].generation < MaxGeneration
    /\ registry' = [r \in DOMAIN registry |->
         IF registry[r] = ticket[w]
         THEN Record(ticket[w].id,ticket[w].generation+1)
         ELSE registry[r]]
    /\ ticket' = [ticket EXCEPT ![w] = Absent]
    /\ UNCHANGED issued

Next ==
    \/ \E p \in Paths : Register(Canonical(p)) \/ Forget(Canonical(p))
    \/ \E w \in Workers : Finish(w) \/ \E r \in DOMAIN registry : Begin(w,r)
    \/ UNCHANGED vars

Spec == Init /\ [][Next]_vars
Distinct == registry["parent"].id = 0 \/ registry["parent"].id # registry["child"].id
Isolation == [][Cardinality({r \in DOMAIN registry : registry'[r] # registry[r]}) <= 1]_vars
FreshCommit == [][
    \A r \in DOMAIN registry :
       (registry'[r].generation # 0 /\ registry'[r] # registry[r]) =>
         ( /\ registry'[r].id = registry[r].id
           /\ registry'[r].generation = registry[r].generation+1
           /\ \E w \in Workers : ticket[w] = registry[r] /\ ticket'[w] = Absent )
]_vars
=============================================================================
