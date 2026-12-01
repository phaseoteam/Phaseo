# @phaseo/ui

React DOM components shared by Phaseo's website (`apps/web`) and desktop app (`apps/desktop`, which includes Factory). They're built on [Base UI](https://base-ui.com) and styled with Tailwind.

Import each component from its own path:

```tsx
import { Button } from "@phaseo/ui/button"
import { cn } from "@phaseo/ui/cn"
```

Each app keeps its own `components/ui/*.tsx` files as one-line re-exports, so code inside the apps imports from the same paths as before.

| Import | What it is |
|---|---|
| `@phaseo/ui/cn` | `cn()`: joins class names, and later Tailwind classes override earlier ones |
| `@phaseo/ui/base-ui-compat` | `renderAsChild`, which turns an `asChild` prop into Base UI's `render` prop |
| `@phaseo/ui/accordion` | `Accordion` and its parts |
| `@phaseo/ui/alert` | `Alert`, `AlertTitle`, `AlertDescription`, `AlertAction` |
| `@phaseo/ui/alert-dialog` | `AlertDialog` and its parts |
| `@phaseo/ui/avatar` | `Avatar` and its parts |
| `@phaseo/ui/badge` | `Badge`, `badgeVariants` |
| `@phaseo/ui/button` | `Button`, `buttonVariants` |
| `@phaseo/ui/calendar` | `Calendar`, `CalendarDayButton`: a date grid. Pass a date-fns `locale` for other languages (needs `react-day-picker`) |
| `@phaseo/ui/callout` | `Callout` (tones info, success, warning, critical; optional `action` for buttons, at the right on wide screens and under the text on narrow ones) and `CALLOUT_TONES`. Use it for any inline notice, never a hand-built tinted box |
| `@phaseo/ui/card` | `Card` and its parts |
| `@phaseo/ui/chart` | `ChartContainer`, `ChartTooltip`, `ChartTooltipContent`, `ChartLegend`, `ChartLegendContent`, `ChartStyle` and the `ChartConfig` type. `ChartTooltipContent` takes `formatNumber` for its values (needs `recharts`) |
| `@phaseo/ui/checkbox` | `Checkbox` |
| `@phaseo/ui/collapsible` | `Collapsible` and its parts |
| `@phaseo/ui/command` | `Command`, `CommandDialog` and their parts (needs `cmdk`) |
| `@phaseo/ui/context-menu` | `ContextMenu` and its parts |
| `@phaseo/ui/copy-button` | `CopyButton`: an icon button that copies `content` and shows a tick. Takes `copy` to swap the clipboard writer (needs `motion`) |
| `@phaseo/ui/date-picker-input` | `DatePickerInput`: a `YYYY-MM-DD` value picked from a calendar popover. Takes `locale`, `pickDateLabel` and `formatDate` (needs `react-day-picker`) |
| `@phaseo/ui/dialog` | `Dialog` and its parts. `DialogContent`, `DialogFooter` take `closeLabel` |
| `@phaseo/ui/dropdown-menu` | `DropdownMenu` and its parts |
| `@phaseo/ui/empty` | `Empty` and its parts, for empty states |
| `@phaseo/ui/hover-card` | `HoverCard` and its layout parts (`HoverCardHeader`, `HoverCardStats`, `HoverCardFacts` and so on) |
| `@phaseo/ui/input` | `Input` |
| `@phaseo/ui/input-group` | `InputGroup` and its parts |
| `@phaseo/ui/kbd` | `Kbd`, `KbdGroup` |
| `@phaseo/ui/label` | `Label` |
| `@phaseo/ui/popover` | `Popover` and its parts |
| `@phaseo/ui/progress` | `Progress` and its parts |
| `@phaseo/ui/radio-group` | `RadioGroup`, `RadioGroupItem` |
| `@phaseo/ui/scroll-area` | `ScrollArea`, `ScrollBar` |
| `@phaseo/ui/select` | `Select` and its parts |
| `@phaseo/ui/separator` | `Separator` |
| `@phaseo/ui/sheet` | `Sheet` and its parts. `SheetContent` takes `closeLabel` |
| `@phaseo/ui/skeleton` | `Skeleton` |
| `@phaseo/ui/slider` | `Slider` |
| `@phaseo/ui/sonner` | `Toaster` for `sonner` toasts. Takes `theme` (`light`, `dark` or `system`) (needs `sonner`) |
| `@phaseo/ui/spinner` | `Spinner`. Takes `label` (its accessible name) |
| `@phaseo/ui/switch` | `Switch` |
| `@phaseo/ui/table` | `Table` and its parts |
| `@phaseo/ui/tabs` | `Tabs` and its parts |
| `@phaseo/ui/textarea` | `Textarea` |
| `@phaseo/ui/toggle` | `Toggle`, `toggleVariants` |
| `@phaseo/ui/toggle-group` | `ToggleGroup`, `ToggleGroupItem` |
| `@phaseo/ui/tooltip` | `Tooltip` and its parts, plus `Tip` for a one-line tooltip |

## Rules

- **No framework imports.** Nothing from `next/*`, `next-intl`, `next-themes` or Electron. The same file has to work in Next.js and in Vite.
- **Text comes in as props.** Components don't translate. If one needs a label such as "Close", it takes a prop with an English default, and the website passes its translation from a thin wrapper in `apps/web/src/components/ui`.
- **No app imports.** Import other files in this package with relative paths (`./button`), never `@/…` or a path into `apps/`.
- **Keep `"use client"`** at the top of every file that uses hooks, context or event handlers, so Next.js treats it as a Client Component. Vite ignores it.
- **Corners are `rounded-md`** (8px) for chips, buttons, inputs and tiles: no pill shapes, and no `rounded-full`, `rounded-lg` or `rounded-xl` on them. Smaller pieces inside them may go smaller. Two deliberate exceptions: the switch track, and the callout style used for alerts.
- **Source, not a build.** The package exports `.tsx` files, and each app compiles them with its own bundler.

## Using it in an app

1. Add `"@phaseo/ui": "workspace:*"` to the app's dependencies. The app also needs the peer dependencies: `react`, `react-dom`, `@base-ui/react`, `class-variance-authority` and `lucide-react`, plus `cmdk` if it uses `@phaseo/ui/command`, `recharts` for `chart`, `sonner` for `sonner`, `react-day-picker` for `calendar` and `date-picker-input`, and `motion` for `copy-button`.
2. Point Tailwind at the package source from the app's main CSS file, or the classes used only here are left out of the build. `Callout` and `InlineChip` take their colour classes from `@phaseo/app-kit/ui-recipes`, so scan those recipe files too, or a `tone="critical"` callout loses its colours:

   ```css
   @source "<relative path to>/packages/shared/ui/src";
   @source "<relative path to>/packages/shared/app-kit/src/ui-recipes/callout.ts";
   @source "<relative path to>/packages/shared/app-kit/src/ui-recipes/inline-chip.ts";
   ```

3. Next.js only: add `@phaseo/ui` to `transpilePackages` in `next.config.mjs`.

## Checks

```sh
pnpm --filter @phaseo/ui typecheck
```
