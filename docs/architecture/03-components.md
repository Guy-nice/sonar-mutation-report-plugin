# 3. Components (C4 level 3)

Two diagrams: Java side, then TypeScript side.

## 3.1 Java side

```mermaid
C4Component
  title Components - Java plugin (scanner and server)

  Container_Ext(agent, "Mutation testing agent", "mutation-report.json")
  ContainerDb_Ext(sonar, "SonarQube Server", "Receives measures and issues")

  Container_Boundary(java, "Java plugin") {
    Component(plugin, "MutationReportPlugin", "Plugin", "Registers all extensions.")
    Component(sensor, "MutationReportSensor", "ProjectSensor", "Runs once per analysis. Only when sonar.mutation.reportPath is set. Refuses an agent diff-scope report on the main branch. FileLookup matches report paths.")
    Component(parser, "ReportParser", "Gson", "Validates schema major 1. Builds Report.")
    Component(report, "Report / Counts", "Value objects", "Immutable. score, alive, killedTotal, testStrength.")
    Component(metrics, "MutationMetrics", "Metrics", "Catalog: Base x Scope (overall, new_). Languages. Keys mutation_*.")
    Component(counts, "MutationCountsComputer", "MeasureComputer", "Sums additive counts of children. Folders get totals.")
    Component(percent, "MutationPercentComputer", "MeasureComputer", "Derives score, strength, density, shares, kill ratio.")
    Component(pages, "MutationPages", "PageDefinition", "Registers overview (global), project (component) and Mutation breakdown (portfolio) pages.")
  }

  Rel(plugin, sensor, "registers")
  Rel(plugin, metrics, "registers")
  Rel(plugin, counts, "registers")
  Rel(plugin, percent, "registers")
  Rel(plugin, pages, "registers")
  Rel(agent, parser, "JSON file")
  Rel(parser, report, "creates")
  Rel(sensor, parser, "calls")
  Rel(sensor, metrics, "uses keys from")
  Rel(sensor, sonar, "saves measures, issues, ad hoc rules")
  Rel(counts, metrics, "uses keys from")
  Rel(percent, metrics, "uses keys from")
  Rel(counts, percent, "runs before")

  UpdateLayoutConfig($c4ShapeInRow="3", $c4BoundaryInRow="1")
```

### Rules in this side
- Sensor is passive. It runs no mutation test.
- Sensor is a project sensor, not a module sensor. Reason: project measures save once. See [ADR 0001](adr/0001-project-level-passive-sensor.md).
- Sensor saves additive counts only. Percentages come from the computers. See [ADR 0002](adr/0002-counts-in-scanner-percentages-on-server.md).
- Sensor saves per-file counts, project counts, per-language measures, one external issue per surviving or uncovered mutant.
- Files not in the analysis are skipped. Mutants on an invalid line are skipped.
- Report paths match the analysis exactly first, then without regard to letter case, `./` prefix or backslashes (Windows reports). Two files that differ only in case are never guessed. A report where no file matches logs a warning.
- Main-branch guard: a report marked `sonar.mutation.source=agent` and `sonar.mutation.scope=diff` (any letter case) fails the scan when it has no pull request key and no branch name. Such a report covers changed lines only and would replace the main-branch analysis.
- Languages: csharp, typescript, javascript, java, python, go. All others go to `other`.

## 3.2 TypeScript side

```mermaid
C4Component
  title Components - Dashboard pages (browser)

  Container_Ext(webapi, "Sonar web API", "REST")
  Container_Ext(sonarui, "Sonar web app", "Calls registerExtension")

  Container_Boundary(ts, "Dashboard pages") {
    Component(eo, "entry-overview.ts", "Entry", "Registers mutationreport/overview. One SonarApi per bundle.")
    Component(epf, "entry-portfolio.ts", "Entry", "Registers mutationreport/portfolio (Mutation breakdown tab of a Portfolio).")
    Component(ep, "entry-project.ts", "Entry", "Registers mutationreport/project. Reads page context.")
    Component(ctx, "context.ts", "Pure", "Maps Sonar options to project, PR or branch.")
    Component(ui, "ui/*", "DOM builders", "overview, portfolioPage, projectPage, prList, prDetail, widgets. No framework.")
    Component(cols, "columns.ts", "Registry", "Portfolio breakdown columns as ratios of sums (coverage, reach, score). Extensible.")
    Component(model, "model.ts", "Pure", "Window, live, adoption, groupByPortfolio, bands, averages, gate status (prGateStatus), whole-project values, score changes of a branch (scoreChanges), the axes of the score line (scoreAxis, timeTicks).")
    Component(api, "api.ts: SonarApi", "DataSource", "Cache 5 min. Max 6 parallel. Pages of 500. Portfolio fallbacks. Reads the quality gate, the main-branch measures and the score history of a branch.")
    Component(store, "store.ts", "localStorage", "Known adopters. Dormant projects for 24 h.")
    Component(types, "types.ts", "Types", "DataSource interface and result shapes.")
  }

  Rel(sonarui, eo, "mount")
  Rel(sonarui, ep, "mount")
  Rel(epf, ui, "renderPortfolioPage")
  Rel(ui, cols, "uses")
  Rel(epf, api, "creates")
  Rel(sonarui, epf, "mount")
  Rel(ep, ctx, "parse")
  Rel(eo, ui, "renderOverview")
  Rel(ep, ui, "renderProjectPage")
  Rel(ui, model, "calls")
  Rel(ui, store, "reads, writes")
  Rel(ui, types, "depends on DataSource")
  Rel(api, types, "implements")
  Rel(eo, api, "creates")
  Rel(ep, api, "creates")
  Rel(api, webapi, "GET")

  UpdateLayoutConfig($c4ShapeInRow="3", $c4BoundaryInRow="1")
```

### Rules in this side
- UI depends on the `DataSource` interface, not on `SonarApi`. Tests and the dev harness use fakes.
- `model.ts` has no I/O. All score, adoption and gate-status math is here.
- Gate result: Sonar checks only new-code conditions on a pull request. The overall `mutation_score` condition is shown as "Main" and never fails a PR (`prGateStatus`).
- `store.ts` is a speed-up only. Every call swallows storage errors.
- No framework. Plain DOM helpers in `ui/dom.ts` (`h` for HTML, `svg` for the score line).
- Score over time (project page): `loadScoreHistory` reads `api/measures/search_history` of `mutation_score` for one branch. It is not windowed and is sorted oldest first. `null` means the history cannot be read; `[]` means the branch has no score. The page reads it after the first paint, so a long history does not delay the pull request list. The chart fills the width of its card: a horizontal position is a share of the width and the text is not scaled. The score axis is around the scores, at least 20 points wide (`scoreAxis`); up to 5 dates are written under the line (`timeTicks`). Score labels that would print on top of each other are hidden after layout (`hideCollidingLabels`, with the pure `spreadLabels`). `SonarApi.all` stops after `MAX_PAGES` pages, so a list that never ends gives `null` here instead of hanging.
- Build: `frontend/build.mjs` writes `overview.js`, `project.js` and `portfolio.js` into `src/main/resources/static/`.
