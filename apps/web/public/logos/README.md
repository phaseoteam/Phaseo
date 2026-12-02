# Provider and lab logos

Phaseo shows these logos to identify the providers, labs and tools listed in its catalogue. Each logo is a trademark of its owner. Showing it does not mean the owner endorses or partners with Phaseo.

We take logos from the owner's own website, brand page, documentation or GitHub organisation. When an owner publishes no vector logo, we trace their own image into an SVG and keep it as close to the original as we can. Some products that have no mark of their own show their parent company's logo.

## Wrong, outdated, or want it removed?

If you represent a provider or lab and anything about your logo or listing is wrong, or you would rather we didn't show it, tell us and we'll fix or remove it:

- Email [support@phaseo.app](mailto:support@phaseo.app), or
- [Open a provider listing issue](https://github.com/phaseoteam/Phaseo/issues/new?template=provider-listing.yml).

A link to your official brand assets helps us get it right first time.

## Adding a logo

- Put files here and register the id in `packages/shared/app-kit/src/logos/manifest.ts`. Add a label in `logoLabels` (`index.ts`) when the name doesn't title-case from the id, and an alias in `logoAliases` for duplicate provider ids.
- Monochrome marks: a pair, `<id>_light.svg` filled `#0D0D0D` and `<id>_dark.svg` filled `#FFFFFF`. Coloured marks that read on both backgrounds: one `<id>.svg`.
- Files must contain only shapes: no scripts, event attributes, `foreignObject`, external links or embedded images. Start with `<svg viewBox="…" fill="none" xmlns="http://www.w3.org/2000/svg"><title>Name</title>`.
