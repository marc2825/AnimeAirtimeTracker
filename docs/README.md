# Documentation

| Document | Contents | Audience |
| --- | --- | --- |
| [product.md](product.md) | Concept, scope, differentiation, information architecture | everyone |
| [architecture.md](architecture.md) | Layers, rendering/caching model, directory responsibilities, key decisions | developers |
| [data-model.md](data-model.md) | Entities, invariants, time conventions, counting units, migrations | developers |
| [data-pipeline.md](data-pipeline.md) | Syoboi Calendar source rules, ingestion commands, request budget, overrides, slot rules, attribution | developers / operators |
| [design-system.md](design-system.md) | Visual concept, tokens, typography, components, page patterns, accessibility, review checklist | developers / designers |
| [performance.md](performance.md) | On-demand rendering, free-tier CPU and database measurements | developers / operators |
| [static-recovery.md](static-recovery.md) | 最終退避・分岐した観測履歴の照合、初回投入の判断、[監査・退避記録](archive/pr75-audit.md) | operators |
| [static-delivery.md](static-delivery.md) | 静的配信の選定、費用、実測、移行・監視・復旧手順 | developers / operators |
| [operations.md](operations.md) | Environments and variables, local setup, deployment, scheduled ingestion, backups, monitoring, security | operators |
| [roadmap.md](roadmap.md) | Plans and priorities: implemented / planned / under consideration / deferred (Japanese). Past changes are in [../CHANGELOG.md](../CHANGELOG.md) | everyone |
| [archive/](archive/) | March 2026 requirements, screen list, prompts, and the November 2026 v1 plan ([plan-2026-11.md](archive/plan-2026-11.md), implemented) — historical, not current requirements | history |

Rules for agents are in [../AGENTS.md](../AGENTS.md); each rule is stated once and linked from elsewhere.
