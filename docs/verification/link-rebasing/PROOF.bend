import Base
import ./paths.bend as Paths
import ./LAWS.bend as Laws

def climb_tail(+tail: Paths.Path, +common: Paths.Path) -> {Paths.climb(Paths.depth(tail), Paths.attach(tail, common)) == common : Paths.Path}:
  match tail:
    case Paths.Root{}:
      {==}
    case Paths.Child{parent, name}:
      climb_tail(parent, common)

def Laws.common_ancestor(common, sourceTail, targetTail):
  %climb_tail(sourceTail, common) : {Paths.attach(targetTail, Paths.climb(Paths.depth(sourceTail), Paths.attach(sourceTail, common))) == Paths.attach(targetTail, _) : Paths.Path}
  {==}

def attach_root(+path: Paths.Path) -> {Paths.attach(path, Paths.Root{}) == path : Paths.Path}:
  match path:
    case Paths.Root{}:
      {==}
    case Paths.Child{parent, name}:
      %attach_root(parent) : {Paths.Child{Paths.attach(parent, Paths.Root{}), name} == Paths.Child{_, name} : Paths.Path}
      {==}

def climb_root(+path: Paths.Path) -> {Paths.climb(Paths.depth(path), path) == Paths.Root{} : Paths.Path}:
  match path:
    case Paths.Root{}:
      {==}
    case Paths.Child{parent, name}:
      climb_root(parent)

def rebase_hits(+source: Paths.Path, +target: Paths.Path) -> {Paths.resolve(source, Paths.rebase(source, target)) == target : Paths.Path}:
  %attach_root(target) : {Paths.resolve(source, Paths.rebase(source, target)) == _ : Paths.Path}
  %climb_root(source) : {Paths.attach(target, Paths.climb(Paths.depth(source), source)) == Paths.attach(target, _) : Paths.Path}
  {==}

def Laws.source_move(oldSource, oldLink, newSource):
  rebase_hits(newSource, Paths.resolve(oldSource, oldLink))

def Laws.target_move(oldSource, oldLink, move):
  rebase_hits(oldSource, move(Paths.resolve(oldSource, oldLink)))

def Laws.both_move(oldSource, oldLink, newSource, move):
  rebase_hits(newSource, move(Paths.resolve(oldSource, oldLink)))
