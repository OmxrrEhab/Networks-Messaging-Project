# GitHub collaboration workflow

Use the existing repository as the team workspace. Agree on the integration branch together and keep it ready for a demo. Each contributor creates and owns a separate feature branch. These are suggested branch names and have yet to be created.

| Member | Suggested branch | Work area |
| --- | --- | --- |
| A | `feature/client-ui` | Mobile web and native clients, protocol adapters, local chat state, and web/native comparison |
| B | `feature/server-networking` | Network server, protocol handlers, routing, delivery, metrics, networking tests |
| C | `feature/accounts-security` | Accounts, group membership, account/group storage, and client encryption primitives |

## Coordinate changes

- Confirm the three-person roster reported by Person B. Use the [team handoff](team-contract.md) for additional features, protocol contracts, and module ownership.
- Give each service or feature a primary folder owner. The interface owner updates the implementation and documents any contract changes in the same PR. Have each affected caller owner review the change.
- Treat root dependency and environment configuration, shared contracts, and shared integration tests as coordinated files. Ask the other owners for review before changing defaults, dependencies, or schemas.
- Work in small commits that explain one change and its purpose. Each team member authors and checks their own contributions and keeps notes on the code they can explain at the defense.
- Keep real tokens, keys, local databases, dependency directories, and other local configuration out of the repo. Add safe examples when configuration is required.

## Review and integration

1. Agree on interfaces and fixtures for parallel work. Land the contract and startup configuration first.
2. Build and test each owned module on its feature branch. Open a PR with the related checklist IDs, a summary, test commands and actual results, and any dependencies on other PRs.
3. Have a teammate review each PR. Coordinate changes to overlapping paths in the PR discussion. Land compatible providers and consumers together if either branch alone would break startup or testing.
4. Integrate the network server, account and persistence adapters, and mobile client through the agreed contracts. Land the selected feature integrations after their prerequisites work.
5. Run the automated test suite on the integrated branch. Verify both transport modes and mixed-protocol delivery. Rehearse on the laptop and all team phones and record evidence in the [requirements matrix](requirements.md).
6. Freeze the demo configuration, capture performance results, link the repository to the team, and prepare the three-page design PDF and printed copy.

The repository link, contributions, and branching history are part of the assessed project. The team handles branch creation, commits, pushes, and merges.
