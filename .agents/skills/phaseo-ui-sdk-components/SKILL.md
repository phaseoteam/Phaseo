---
name: phaseo-ui-sdk-components
description: Builds a custom React component in the Phaseo web app from UI SDK (@ui-sdk/core and @ui-sdk/react) and styles it to match our Base UI components (shadcn base-rhea, as customised in @phaseo/ui). Use when a component needs behaviour that neither @phaseo/ui nor Base UI ships, such as a rating, stepper, transfer list or custom picker, or when the user mentions ui-sdk. Not for standard dialogs, menus, selects or popovers (use @phaseo/ui), and not for UI SDK API questions on their own (use ui-sdk).
---

# Phaseo components built with UI SDK

Our UI is Base UI, styled as shadcn's `base-rhea` and then customised in `packages/shared/ui`. UI SDK is only for components that Base UI doesn't ship. It supplies the behaviour (keyboard, focus, ARIA, popups), and we supply the look, so the result should be indistinguishable from an `@phaseo/ui` component.

## Before you build

1. Check `packages/shared/ui/README.md` and `apps/web/src/components/ui`. If something there already does the job, use it and stop.
2. Check Base UI (`@base-ui/react`). If it ships the primitive, wrap it in `packages/shared/ui` the way the other components do. Don't use UI SDK for that.
3. Otherwise, use the `ui-sdk` skill for the behaviour (path 2, "Build a component or behavior ui-sdk doesn't ship"), and this skill for where the code goes and how it looks.

## Where the code goes

- Only `apps/web` depends on UI SDK. Don't add it to `packages/shared/ui` or `apps/desktop` while it is in beta: a breaking change there would reach the website, the desktop app and Factory at once.
- Put the primitive (`definePrimitive`) in `apps/web/src/components/primitives/<name>/<name>.ts`.
- Put the React parts (`createParts`) and the styled component in `apps/web/src/components/primitives/<name>/<name>.tsx`. Start the file with `"use client"`.
- Import components from their own entries (`@ui-sdk/react/popover`), never a package root and never `@ui-sdk/core/internal/*`.
- The `ui-sdk` skill says to import `@ui-sdk/core/layer.css` at the top of the global stylesheet. That file first ships in 0.1.0-beta.24; we pin 0.1.0-beta.23, so don't add the import yet. When the version moves to beta.24 or later, add `@import "@ui-sdk/core/layer.css";` as the first line of `apps/web/src/styles/globals.css` in the same change.
- Never import `@ui-sdk/core/web.css`; it brings UI SDK's own look.

## Match the style

1. **Copy class strings from our nearest component, not from upstream.** For a popup, copy from `packages/shared/ui/src/popover.tsx` or `select.tsx`; for a list item, `dropdown-menu.tsx`; for a field, `input.tsx`. Our versions differ from stock base-rhea (for example `rounded-md` where upstream uses `rounded-2xl`), so stock shadcn output is the wrong reference.
2. **Use `cn` from `@phaseo/ui/cn`** and accept a `className` prop on every styled part, merged last.
3. **Use theme tokens only**: `bg-popover`, `text-muted-foreground`, `ring-foreground/5`, `border-input`, `focus-visible:ring-ring/30` and so on. No raw colours.
4. **Map the state attributes.** UI SDK and Base UI mostly use the same names, so most classes work unchanged: `data-open`, `data-closed`, `data-starting-style`, `data-ending-style`, `data-side`, `data-align`, `data-disabled`, `data-checked`, and the `--anchor-width`, `--available-height` and `--transform-origin` variables. Check the component's "Styling" section in `node_modules/@ui-sdk/react/docs/components/<name>.md` for anything else. Where our class relies on `:focus` for a highlighted item, use `data-highlighted` if UI SDK moves a highlight instead of real focus.
   - `shadcn/tailwind.css` (imported by `globals.css`) redefines the `data-open`, `data-closed`, `data-checked`, `data-unchecked`, `data-selected`, `data-disabled` and `data-active` variants. Most also accept a bare attribute, but `data-selected:` only matches `data-selected="true"`. A primitive that writes a bare `data-selected` gets no style; style `aria-selected:` instead, or write the string `"true"`.
5. **Set `data-slot` through the primitive's slots**, never by hand in the React file.
6. **Shadcn's `ui-sdk-rhea` style is a starting point when you're unsure how a part maps.** `https://ui.shadcn.com/r/styles/ui-sdk-rhea/<name>.json` shows stock base-rhea classes moved onto UI SDK parts. Then apply our customisations from step 1.

## Checklist

```text
- [ ] Confirmed neither @phaseo/ui nor Base UI covers it
- [ ] Primitive and parts in apps/web/src/components/primitives/<name>/
- [ ] Class strings taken from the nearest @phaseo/ui component; tokens only
- [ ] Every styled part takes className through cn
- [ ] Tests from the ui-sdk skill pass (keyboard, focus, ARIA)
- [ ] Checked side by side with the matching @phaseo/ui component, in light and dark mode
```

## Watch out for

- **Nested overlays.** A UI SDK popup inside a Base UI dialog (or the reverse) means two libraries handle focus trapping, outside clicks and scroll lock. Test Escape, outside click and Tab inside the nested case before shipping.
- **Upgrades.** The version is pinned exactly in `apps/web/package.json`. The workspace's `minimumReleaseAge` holds back anything published in the last 7 days, so pick a release at least a week old. Update it on purpose, read the UI SDK changelog, and reinstall the skill (`npx skills@latest add vercel-labs/ui -a codex --copy -y -s ui-sdk`, then `pnpm skills:sync`) so its docs match. The skills CLI rewrites all of `skills-lock.json` in a newer format; keep only the `ui-sdk` entry's change.
