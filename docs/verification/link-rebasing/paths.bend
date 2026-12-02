import Base

# Segment IDs stand for exact, normalized folder/file names on one root.
type Path is Data:
  Root{}
  Child{parent: Path, name: Nat}

type Link is Data:
  Relative{up: Nat, down: Path}

def depth(path: Path) -> Nat:
  match path:
    case Root{}:
      0n
    case Child{parent, name}:
      1n+depth(parent)

# Append a root-relative route to a base path.
def attach(route: Path, base: Path) -> Path:
  match route:
    case Root{}:
      base
    case Child{parent, name}:
      Child{attach(parent, base), name}

def climb(up: Nat, path: Path) -> Path:
  match up path:
    case 0n path:
      path
    case 1n+rest Root{}:
      Root{}
    case 1n+rest Child{parent, name}:
      climb(rest, parent)

def resolve(source: Path, link: Link) -> Path:
  match link:
    case Relative{up, down}:
      attach(down, climb(up, source))

# Source is the containing folder, not the Markdown File itself.
# Without a supplied common ancestor, this climbs to the workspace root.
def rebase(source: Path, target: Path) -> Link:
  Relative{depth(source), target}
