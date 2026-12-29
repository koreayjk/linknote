# LinkNote Design System — Clean Canvas

> **Aesthetic Direction**: *Clean Canvas (Notion × Apple Notes)* — Pure white writing canvas (`#FFFFFF`), warm stone-gray sidebars (`#F7F7F5`), crisp 1px hairline borders (`#EAEAE6`), deep ink typography (`#191919`), and a single signature blue accent (`#2383E2`). Light mode default with instant Warm Charcoal dark mode (`#191919` / `#202020`).

## Color Tokens

| Token | Light (Default) | Dark (`[data-theme="dark"]`) | Role |
| :--- | :--- | :--- | :--- |
| `--bg-canvas` | `#FFFFFF` | `#191919` | Main editor, database, and graph surface |
| `--bg-sidebar` | `#F7F7F5` | `#202020` | Left navigation & right backlinks panel |
| `--bg-elevated` | `#FFFFFF` | `#262626` | Modals, popovers, kanban cards |
| `--bg-subtle` | `#F1F1EF` | `#2C2C2C` | Hover fills, segmented tracks, inputs |
| `--bg-active` | `#E8E7E3` | `#333333` | Active sidebar item / selected folder |
| `--border-hairline` | `#EAEAE6` | `#2E2E2E` | Primary 1px structural dividers |
| `--border-strong` | `#D5D4CE` | `#404040` | Interactive control borders |
| `--text-primary` | `#191919` | `#EBEBEB` | Titles, body copy, primary labels |
| `--text-secondary` | `#5F5E5B` | `#A3A3A3` | Metadata, descriptions, secondary icons |
| `--text-muted` | `#8F8E8A` | `#737373` | Placeholders, shortcut badges, timestamps |
| `--accent` | `#2383E2` | `#4E9EF5` | Primary CTA, wikilinks, focus rings |
| `--accent-hover` | `#1B6EC2` | `#69AEF7` | Primary CTA hover |
| `--accent-soft` | `rgba(35, 131, 226, 0.10)` | `rgba(78, 158, 245, 0.16)` | Wikilink chips, active accents |

## Typography
- **UI & Editorial**: `Pretendard Variable`, `Pretendard`, `-apple-system`, `BlinkMacSystemFont`, `Apple SD Gothic Neo`, `sans-serif`
- **Code & Shortcuts**: `JetBrains Mono`, `ui-monospace`, `SFMono-Regular`, `Menlo`, `monospace`
- **Editor Measure**: `max-w-[740px]` centered, body `15.5px / 1.75`, title `34px / 1.2 / -0.025em`

## Anti-Slop Rules
- No purple/indigo gradients, no neon glow, no `Sparkles` icon, no default frosted-glass cards.
- 1px hairline borders instead of heavy drop shadows; shadows reserved strictly for floating popovers and modals.
