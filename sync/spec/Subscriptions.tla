---------------------------- MODULE Subscriptions ----------------------------
EXTENDS Naturals

(*
A single Folder has a durable head, a bounded log and independent readers.
The transport may drop buffered frames on disconnect. Publication.tla
separately checks the data inside a snapshot and a batch.
*)
CONSTANTS Limit, Retain
Clients == {"editor","cli"}
VARIABLES head, cursor, phase, pending
vars == <<head,cursor,phase,pending>>

Init ==
    /\ head = 0
    /\ cursor = [c \in Clients |-> 0]
    /\ phase = [c \in Clients |-> "offline"]
    /\ pending = cursor

Publish ==
    /\ head < Limit
    /\ head' = head + 1
    /\ UNCHANGED <<cursor,phase,pending>>

Disconnect(c) ==
    /\ phase[c] # "offline"
    /\ phase' = [phase EXCEPT ![c] = "offline"]
    /\ pending' = [pending EXCEPT ![c] = cursor[c]]
    /\ UNCHANGED <<head,cursor>>

\* A status handshake reports the head, but has delivered no changes.
Connect(c) ==
    /\ phase[c] = "offline"
    /\ phase' = [phase EXCEPT ![c] = "watch"]
    /\ UNCHANGED <<head,cursor,pending>>

Read(c) ==
    /\ phase[c] = "watch" /\ cursor[c] < head
    /\ phase' = [phase EXCEPT ![c] =
         IF head - cursor[c] > Retain THEN "snapshot" ELSE "batch"]
    /\ pending' = [pending EXCEPT ![c] = head]
    /\ UNCHANGED <<head,cursor>>

\* The SDK consumes a frame one batch at a time. On expiry it can replace
\* the view with a complete snapshot and subscribe from that version.
Deliver(c) ==
    /\ phase[c] \in {"snapshot","batch"}
    /\ cursor' = [cursor EXCEPT ![c] =
         IF phase[c] = "snapshot" THEN pending[c] ELSE @ + 1]
    /\ phase' = [phase EXCEPT ![c] =
         IF cursor'[c] = pending[c] THEN "watch" ELSE "batch"]
    /\ UNCHANGED <<head,pending>>

Progress(c) == Connect(c) \/ Read(c) \/ Deliver(c)
Next == Publish \/ \E c \in Clients : Disconnect(c) \/ Progress(c)
Spec == Init /\ [][Next]_vars /\ \A c \in Clients : WF_vars(Progress(c))

Bounds == \A c \in Clients : cursor[c] <= pending[c] /\ pending[c] <= head
NoGaps == [][\A c \in Clients :
    cursor'[c] # cursor[c] =>
       (cursor'[c] > cursor[c] /\
          ((phase[c] = "batch" /\ cursor'[c] = cursor[c]+1)
           \/ (phase[c] = "snapshot" /\ cursor'[c] = pending[c])))
]_vars
Independent == [][\A c \in Clients :
    cursor'[c] # cursor[c] => \A d \in Clients \ {c} : cursor'[d] = cursor[d]
]_vars
CatchUp == \A c \in Clients :
    (<>[](phase[c] # "offline")) => <>[](cursor[c] = head)
=============================================================================
