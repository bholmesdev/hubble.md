------------------------------ MODULE Examples ------------------------------
EXTENDS Identity, TLC, Json

\* Export the oracle for each reachable input, without relying on ID order.
Example ==
    IF root = "original" /\ status = "available" THEN
      PrintT(ToJson([before |-> {[node |-> x, id |-> ids[x.key]] : x \in base},
                     after |-> {[node |-> x, id |-> Resolve(x)] : x \in disk}]))
    ELSE TRUE
=============================================================================
