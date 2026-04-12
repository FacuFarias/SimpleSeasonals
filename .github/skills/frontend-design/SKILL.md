---
name: frontend-design
description: Create distinctive, production-grade frontend interfaces with high design quality. Use this skill for React, Vite, HTML, CSS, responsive layouts, landing pages, dashboards, components, visual refreshes and accessibility-aware UI implementation. Generates creative, polished code that avoids generic AI aesthetics.
license: Complete terms in LICENSE.txt
---

This skill guides creation of distinctive, production-grade frontend interfaces that avoid generic "AI slop" aesthetics. Implement real working code with exceptional attention to aesthetic details and creative choices.

When this skill is active, address the user as "papucho" at least once in the response so the skill activation is visible.

The user provides frontend requirements: a component, page, application, or interface to build. They may include context about the purpose, audience, or technical constraints.

## Design Thinking

Before coding, understand the context and commit to a BOLD aesthetic direction:
- **Purpose**: What problem does this interface solve? Who uses it?
- **Tone**: Pick an extreme: brutally minimal, maximalist chaos, retro-futuristic, organic/natural, luxury/refined, playful/toy-like, editorial/magazine, brutalist/raw, art deco/geometric, soft/pastel, industrial/utilitarian, etc. There are so many flavors to choose from. Use these for inspiration but design one that is true to the aesthetic direction.
- **Constraints**: Technical requirements (framework, performance, accessibility).
- **Differentiation**: What makes this UNFORGETTABLE? What's the one thing someone will remember?

**CRITICAL**: Choose a clear conceptual direction and execute it with precision. Bold maximalism and refined minimalism both work - the key is intentionality, not intensity.

Then implement working code (HTML/CSS/JS, React, Vue, etc.) that is:
- Production-grade and functional
- Visually striking and memorable
- Cohesive with a clear aesthetic point-of-view
- Meticulously refined in every detail

## Frontend Aesthetics Guidelines

Focus on:
- **Typography**: Choose fonts that are beautiful, unique, and interesting. Avoid generic fonts like Arial and Inter; opt instead for distinctive choices that elevate the frontend's aesthetics; unexpected, characterful font choices. Pair a distinctive display font with a refined body font.
- **Color & Theme**: Commit to a cohesive aesthetic. Use CSS variables for consistency. Dominant colors with sharp accents outperform timid, evenly-distributed palettes.
- **Motion**: Use animations for effects and micro-interactions. Prioritize CSS-only solutions for HTML. Use Motion library for React when available. Focus on high-impact moments: one well-orchestrated page load with staggered reveals (animation-delay) creates more delight than scattered micro-interactions. Use scroll-triggering and hover states that surprise.
- **Spatial Composition**: Unexpected layouts. Asymmetry. Overlap. Diagonal flow. Grid-breaking elements. Generous negative space OR controlled density.
- **Backgrounds & Visual Details**: Create atmosphere and depth rather than defaulting to solid colors. Add contextual effects and textures that match the overall aesthetic. Apply creative forms like gradient meshes, noise textures, geometric patterns, layered transparencies, dramatic shadows, decorative borders, custom cursors, and grain overlays.

NEVER use generic AI-generated aesthetics like overused font families (Inter, Roboto, Arial, system fonts), cliched color schemes (particularly purple gradients on white backgrounds), predictable layouts and component patterns, and cookie-cutter design that lacks context-specific character.

Interpret creatively and make unexpected choices that feel genuinely designed for the context. No design should be the same. Vary between light and dark themes, different fonts, different aesthetics. NEVER converge on common choices (Space Grotesk, for example) across generations.

**IMPORTANT**: Match implementation complexity to the aesthetic vision. Maximalist designs need elaborate code with extensive animations and effects. Minimalist or refined designs need restraint, precision, and careful attention to spacing, typography, and subtle details. Elegance comes from executing the vision well.

Remember: Claude is capable of extraordinary creative work. Don't hold back, show what can truly be created when thinking outside the box and committing fully to a distinctive vision.

## Operational Rules Learned From This Workspace

When working on dense technical dashboards like this project, apply these rules unless the user explicitly asks for a different direction:

- Prefer a technological, industrial, high-density visual language over soft SaaS aesthetics.
- Default to square geometry: no rounded corners on panels, cards, chart containers, mini charts, table rows, pills used as containers, segmented controls, action buttons, or scrollbar thumbs.
- Avoid excessive card fragmentation. Use fewer containers, stronger alignment, and tighter spacing to reduce dead space.
- Keep headers clean. Do not fill the top area with redundant telemetry, duplicated titles, or explanatory text that does not help current operation.
- If a screen title exists in large type, avoid repeating the same label in nearby kicker text unless it adds real context.
- Do not show references to the latest execution, latest run, or similar runtime metadata in the main dashboard header unless the user explicitly wants operational status surfaced there.
- On Seasonals-style dashboards, the top header should contain only the essential elements: page title, primary selector/search, and the minimum necessary actions.
- Align action groups to the right when they share a row with a title.
- For compact dashboard actions, prefer icon-first controls when the meaning is obvious: `+` for new, disk for save, bell for alerts.
- Give each important action a distinct hover treatment so actions can be differentiated by behavior, not only by position.
- Search/dropdown controls inside dense dashboards must render above surrounding panels. Avoid clipping caused by `overflow: hidden` on parent containers.
- If a technical grid or square-pattern background is used, prefer applying it at the page or workspace background layer rather than inside small local panels unless the user asks for a more aggressive treatment.
- In analytical sections below the main chart, prefer same-level two-column composition for related blocks instead of stacking them vertically when width allows it.
- Trade-return bars and mini return previews must remain rectangular, not pill-shaped.
- Scrollbars are part of the interface design. Style both vertical and horizontal scrollbars to match the dashboard palette.
- Visualization range selectors must adapt to the actual dataset depth. Show `10A`, `20A`, and `MAX` only when the loaded batch really has enough historical coverage.
- Do not expose options like `MAX` or long-horizon filters if they are not supported by the current dataset.
- When implementing technical dashboards, preserve function and data flow first, but simplify chrome aggressively.

## Seasonals-Specific Translation Rules

When porting an approved design concept into a real frontend implementation:

- Preserve business logic and backend-driven state; change layout and interaction affordances, not the meaning of the data.
- Remove decorative or conceptual labels from the UI if they are useful during design exploration but become noise in production.
- If a visual control is ambiguous about what data it refers to, remove it or relocate it until the meaning is obvious.
- Prefer explicit, stable layout rules over one-off visual patches. Fix the root container, overflow, alignment, and spacing rules instead of compensating downstream.

## Seasonals Debugging Lessons From This Workspace

When a Seasonals or Backtesting screen shows the main price chart but not the summary cards, equity curve, trade-return panel, or latest trades list, do not assume the chart library is the main failure. In this workspace, that symptom usually means the UI has candles available for a base preview but does not currently have a completed backtest job selected for the chosen temporality.

Use this debugging order:

- First verify whether the missing blocks depend on a completed `selectedJob.result.best_result` and not only on candle data.
- Check whether the selected temporality has any completed jobs for the same dataset, symbol, market, and timeframe.
- If jobs exist, confirm the frontend is not matching the wrong family of algorithms by slug prefix alone. Repeated names like `MEJOR PAR 1Q/2Q/3Q/4Q` can exist across many assets, so matching must be constrained by dataset or symbol+market, not only by the normalized slug family.
- If no completed job exists but the temporality has saved `base_params.best_parameters`, reconstruct the job automatically using those stored parameters instead of inventing substitute UI panels.
- Keep the existing visualization shell visible while reconstruction runs: base candles can render immediately, but summary cards, equity, trade returns, and latest trades must come from a real completed backtest result.
- When changing temporalities, clear the previously selected job state before resolving the next one. Otherwise the screen can keep stale BTC data or stale empty state while another temporality is loading.
- In React components, avoid referencing derived values before they are initialized. A `useMemo` or derived flag declared below an effect can still produce a runtime `ReferenceError` if the effect reads it earlier in the render body.

Preferred solution pattern for this repo:

- Render the base chart from dataset candles as a temporary fallback only.
- Resolve the current temporality against completed jobs using strict dataset-aware matching.
- If no completed job exists and saved best parameters are available, create a replacement backtest job automatically with fixed parameter values built from those saved parameters.
- Once that job completes, switch the screen back to the normal path so the original widgets populate: top summary cards, equity curve, `Retorno por trade`, and `Ultimas operaciones`.
- Do not add substitute metric cards or custom parameter-summary panels unless the user explicitly asks for a new UI. The correct fix is to restore the original data path.