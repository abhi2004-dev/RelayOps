---
name: production-saas-ui
description: Enforces clean, restrained, enterprise B2B SaaS UI inspired by Linear, Stripe, and Resend. Use whenever creating or modifying any frontend page, component, modal, table, or styling in apps/web.
---

# Production SaaS UI Guidelines

All frontend pages, layouts, components, modals, tables, and styles in `apps/web` MUST follow this restrained, high-craft enterprise B2B SaaS design system inspired by **Linear**, **Stripe**, and **Resend**.

---

## 1. Banned "AI Slop" Patterns (Hard Rejections)

Do **not** ship any of the following in `apps/web`:

- **No** neon gradients, radial glowing orbs, purple/cyan/pink cyberpunk palettes, glassmorphism blurs (`backdrop-blur`), or floating blob backgrounds.
- **No** gratuitous emojis in UI labels, navigation items, buttons, empty states, or table headers.
- **No** animated pulsing hero cards or decorative ambient motion.
- **No** marketing fluff banners or oversized hero text inside an operational dashboard.

---

## 2. Color System (Light-First Enterprise Neutral)

Design light-first with crisp neutral surfaces and border-driven hierarchy:

- **Surfaces:**
  - Page canvas: `#FAFAFA` (`bg-zinc-50`)
  - Elevated surfaces, cards, and modals: `#FFFFFF` (`bg-white`)
  - Subtle secondary fills (hover states, subtle chips, table headers): `#F4F4F5` (`bg-zinc-100`)
- **Borders & Elevation:**
  - Use crisp 1px `#E4E4E7` (`border-zinc-200`) borders for visual hierarchy instead of heavy drop shadows.
  - Limit elevation to `shadow-xs` or `shadow-sm` maximum, and reserve shadows for modals, dropdowns, and popovers only.
- **Text Hierarchy:**
  - Primary text: `#09090B` (`text-zinc-950`)
  - Secondary text: `#52525B` (`text-zinc-600`)
  - Muted / metadata text: `#71717A` (`text-zinc-500`)
- **Accents & Interactive States:**
  - Primary CTA accent: restrained dark charcoal `#18181B` (`bg-zinc-900 text-white hover:bg-zinc-800`)
  - Semantic blue `#2563EB`: reserved strictly for focus rings (`focus-visible:ring-blue-600` / `#2563EB`) and text links.
- **Status Badges:**
  - Muted, low-saturation tinted pills with subtle 1px borders:
    - **sent**: emerald tint (e.g., `bg-emerald-50 text-emerald-700 border-emerald-200`)
    - **scheduled / delayed**: amber tint (e.g., `bg-amber-50 text-amber-700 border-amber-200`)
    - **processing**: sky tint (e.g., `bg-sky-50 text-sky-700 border-sky-200`)
    - **failed**: rose tint (e.g., `bg-rose-50 text-rose-700 border-rose-200`)

---

## 3. Typography & Data Density

- **Fonts:**
  - UI text: `Inter` via `next/font/google`.
  - Technical data: `JetBrains Mono` via `next/font/google` for IDs, timestamps, counts, SMTP message IDs, and rate limits.
- **Numeric Alignment:**
  - Apply `tabular-nums` to all metrics, table counts, durations, rate limits, and timestamps so vertical columns align cleanly.
- **Compact Enterprise Spacing:**
  - Table row heights: `40px–44px` (`h-10` to `h-11`).
  - Body text: `13px–14px` (`text-sm`).
  - Table column headers: `12px` uppercase muted labels (`text-xs font-medium uppercase tracking-wider text-zinc-500`).

---

## 4. Layout & UX Craft

- **Application Shell:**
  - Fixed left navigation sidebar (`220px–240px` wide), `#FAFAFA` (`bg-zinc-50`) background with a crisp 1px right border (`border-r border-zinc-200`).
  - Sticky top header (`56px` / `h-14` height) containing search and the primary action button.
- **Icons:**
  - Use `lucide-react` icons exclusively (`strokeWidth={1.75}`, `size={16}` / `h-4 w-4`).
  - Never use raw emojis in UI elements.
- **State Completeness:**
  - Every data view **must** include:
    1. Skeleton loading states (`Skeleton`) matching the layout geometry.
    2. Crisp empty states (`EmptyState`) with a clear next action.
    3. Inline form validation with clear field-level error messages.
    4. Non-intrusive toast notifications for async feedback.
- **Reusable Component Primitives:**
  - Build and reuse shared UI primitives in `apps/web/src/components/ui/`:
    - `Button`
    - `Badge`
    - `Modal`
    - `Table`
    - `Input`
    - `EmptyState`
    - `Skeleton`
  - Do not duplicate ad-hoc Tailwind utility strings across pages and feature components when a primitive should encapsulate the pattern.

---

## 5. Pre-Commit Checklist for `apps/web`

Before finishing any frontend change in `apps/web`:

1. Confirm light-first `#FAFAFA` / `#FFFFFF` / `#E4E4E7` tokens are used consistently with zero banned "AI Slop" effects.
2. Confirm `Inter` and `JetBrains Mono` + `tabular-nums` are applied properly to prose vs. IDs/metrics/timestamps.
3. Confirm all icons come from `lucide-react` (`strokeWidth={1.75}`, `16px`).
4. Confirm loading skeletons, empty states, inline validation, and toast feedback are wired cleanly via `apps/web/src/components/ui/`.
