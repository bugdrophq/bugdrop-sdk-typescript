# Upgrade to the BugDrop SDK 0.3.0

Install `@bugdrophq/bugdrop@0.3.0` and remove the former `@bugdrophq/bugdrop-server`
dependency from your package manifest. Update backend imports before rebuilding.

| Previous import                     | New import                          |
| ----------------------------------- | ----------------------------------- |
| `@bugdrophq/bugdrop`                | `@bugdrophq/bugdrop`                |
| `@bugdrophq/bugdrop/opt-in`         | `@bugdrophq/bugdrop/opt-in`         |
| `@bugdrophq/bugdrop-server`         | `@bugdrophq/bugdrop/server`         |
| `@bugdrophq/bugdrop-server/opt-in`  | `@bugdrophq/bugdrop/server/opt-in`  |
| `@bugdrophq/bugdrop-server/adapter` | `@bugdrophq/bugdrop/server/adapter` |
| `@bugdrophq/bugdrop-server/node`    | `@bugdrophq/bugdrop/server/node`    |

Earlier private bundles used `@bugdrop/browser` and `@bugdrop/server`. Replace the browser
name with `@bugdrophq/bugdrop` and use the corresponding path in the new server column.
Regenerate your lockfile and keep server imports and credentials in backend code. A browser
build that encounters a server import resolves to a rejecting guard.

The capability exchange and hosted Widget pin stay the same. See the
[server SDK guide](server.md) and the [V1 example](../examples/v1-backend/README.md).
