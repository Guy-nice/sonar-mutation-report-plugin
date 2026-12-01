package com.nice.sonar.mutation;

import java.io.IOException;
import java.io.Reader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import org.sonar.api.batch.fs.InputComponent;
import org.sonar.api.batch.fs.InputFile;
import org.sonar.api.batch.rule.Severity;
import org.sonar.api.batch.sensor.SensorContext;
import org.sonar.api.batch.sensor.SensorDescriptor;
import org.sonar.api.batch.sensor.issue.NewExternalIssue;
import org.sonar.api.batch.sensor.issue.NewIssueLocation;
import org.sonar.api.issue.impact.SoftwareQuality;
import org.sonar.api.rules.CleanCodeAttribute;
import org.sonar.api.rules.RuleType;
import org.sonar.api.measures.Metric;
import org.sonar.api.scanner.sensor.ProjectSensor;
import org.sonar.api.utils.log.Logger;
import org.sonar.api.utils.log.Loggers;

/**
 * Passive: reads the report the agent produced and publishes it. Runs no mutation testing.
 *
 * Runs once per analysis (a project sensor), not once per module: the report is repo-wide, its paths are
 * relative to the project root, and project measures can only be saved once. A module-level sensor would fail
 * multi-module builds with "Can not add the same measure twice".
 *
 * Publishes additive counts per file and for the project (folders are summed up by the computers, and
 * every percentage is derived server-side from counts), per-language project measures, and one external
 * issue per surviving or uncovered mutant.
 */
public class MutationReportSensor implements ProjectSensor {

  private static final Logger LOG = Loggers.get(MutationReportSensor.class);
  public static final String REPORT_PATH = "sonar.mutation.reportPath";
  /** Optional group shown beside the component on the overview, e.g. a team or product area. */
  public static final String PORTFOLIO = "sonar.mutation.portfolio";
  public static final String ENGINE_ID = "mutation-report";
  /** Set by the mutation agent on the scans it runs itself: who made the report and how much code it covers. */
  public static final String SOURCE = "sonar.mutation.source";
  public static final String SCOPE = "sonar.mutation.scope";

  @Override
  public void describe(SensorDescriptor descriptor) {
    descriptor.name("Mutation Report").onlyWhenConfiguration(c -> c.hasKey(REPORT_PATH));
  }

  @Override
  public void execute(SensorContext context) {
    String configured = context.config().get(REPORT_PATH).orElseThrow();
    Path path = context.fileSystem().baseDir().toPath().resolve(configured);
    if (!Files.isRegularFile(path)) {
      LOG.warn("Mutation report not found: {}", path);
      return;
    }
    refuseDiffScopeOnMainBranch(context);
    Report report;
    try (Reader reader = Files.newBufferedReader(path, StandardCharsets.UTF_8)) {
      report = ReportParser.parse(reader);
    } catch (IOException | IllegalArgumentException e) {
      throw new IllegalStateException("Invalid mutation report " + path + ": " + e.getMessage(), e);
    }

    publishProject(context, report);
    publishLanguages(context, report);
    int files = publishFiles(context, report);
    int issues = publishIssues(context, report);
    LOG.info("Mutation Report: published mutation_score={} ({} files, {} issues) from {}",
        report.summary.overall.score().isPresent() ? round1(report.summary.overall.score().getAsDouble()) : "n/a",
        files, issues, path);
  }

  /**
   * A scan the agent ran by hand covers the changed lines only, and has no CI build behind it. Stored as
   * the main branch's latest analysis it would replace the project's whole-code measures, so it is refused
   * there. Pull request and named-branch analyses are fine. CI scans do not carry the agent mark.
   */
  static void refuseDiffScopeOnMainBranch(SensorContext context) {
    boolean agentDiffScan = "agent".equalsIgnoreCase(context.config().get(SOURCE).orElse("").trim())
        && "diff".equalsIgnoreCase(context.config().get(SCOPE).orElse("").trim());
    boolean mainBranch = context.config().get("sonar.pullrequest.key").isEmpty()
        && context.config().get("sonar.branch.name").isEmpty();
    if (agentDiffScan && mainBranch) {
      throw new IllegalStateException("Refused: this analysis would be stored as the main branch, but the report "
          + "was made by the mutation agent for changed lines only (" + SCOPE + "=diff). It would replace the "
          + "project's whole-code coverage and measures. Run it on a pull request or a named branch, or let CI "
          + "upload the report.");
    }
  }

  private static void publishProject(SensorContext context, Report report) {
    InputComponent project = context.project();
    saveCounts(context, project, report.summary.overall, MutationMetrics.Scope.OVERALL);
    if (report.summary.changed != null) {
      saveCounts(context, project, report.summary.changed, MutationMetrics.Scope.NEW);
    }
    if (report.threshold != null) {
      save(context, project, MutationMetrics.thresholdKey(), Metric.ValueType.PERCENT, report.threshold);
    }
    if (report.scoreBefore != null) {
      save(context, project, MutationMetrics.scoreBeforeKey(), Metric.ValueType.PERCENT, report.scoreBefore);
    }
    if (report.durationSec != null) {
      save(context, project, MutationMetrics.durationKey(), Metric.ValueType.INT, report.durationSec);
    }
    context.config().get(PORTFOLIO).map(String::trim).filter(s -> !s.isEmpty()).ifPresent(p ->
        context.<String>newMeasure().forMetric(portfolioMetric()).on(project).withValue(p).save());
  }

  @SuppressWarnings({"unchecked", "rawtypes"})
  private static Metric portfolioMetric() {
    return new Metric.Builder(MutationMetrics.portfolioKey(), MutationMetrics.portfolioKey(), Metric.ValueType.STRING).create();
  }

  private static void publishLanguages(SensorContext context, Report report) {
    Map<String, Report.Scoped> buckets = new HashMap<>();
    for (Map.Entry<String, Report.Scoped> e : report.languages.entrySet()) {
      buckets.merge(MutationMetrics.bucket(e.getKey()), e.getValue(), MutationReportSensor::merge);
    }
    for (Map.Entry<String, Report.Scoped> e : buckets.entrySet()) {
      saveLanguage(context, e.getKey(), e.getValue().overall, MutationMetrics.Scope.OVERALL);
      if (e.getValue().changed != null) {
        saveLanguage(context, e.getKey(), e.getValue().changed, MutationMetrics.Scope.NEW);
      }
    }
  }

  private static void saveLanguage(SensorContext context, String lang, Counts c, MutationMetrics.Scope scope) {
    InputComponent project = context.project();
    c.score().ifPresent(v -> save(context, project, MutationMetrics.languageKey(lang, "score", scope),
        Metric.ValueType.PERCENT, v));
    save(context, project, MutationMetrics.languageKey(lang, "total", scope), Metric.ValueType.INT, c.total);
    save(context, project, MutationMetrics.languageKey(lang, "killed", scope), Metric.ValueType.INT, c.killed);
    save(context, project, MutationMetrics.languageKey(lang, "survived", scope), Metric.ValueType.INT, c.survived);
  }

  static Report.Scoped merge(Report.Scoped a, Report.Scoped b) {
    return new Report.Scoped(add(a.overall, b.overall),
        a.changed == null || b.changed == null ? (a.changed != null ? a.changed : b.changed) : add(a.changed, b.changed));
  }

  static Counts add(Counts a, Counts b) {
    return new Counts(a.total + b.total, a.killed + b.killed, a.timedOut + b.timedOut,
        a.memoryError + b.memoryError, a.survived + b.survived, a.noCoverage + b.noCoverage,
        a.unknown + b.unknown, a.suppressed + b.suppressed,
        sum(a.testsExecuted, b.testsExecuted), sum(a.testKills, b.testKills));
  }

  private static Integer sum(Integer a, Integer b) {
    return a == null ? b : (b == null ? a : Integer.valueOf(a + b));
  }

  /**
   * Finds the analysis file for a path in the report. An exact path match comes first. A report written on Windows can
   * differ in letter case (the file system does not care), so a case-insensitive match is the second try. Two files that
   * differ only in case are never guessed.
   */
  static final class FileLookup {
    private final SensorContext context;
    private Map<String, InputFile> byLowerCase;

    FileLookup(SensorContext context) {
      this.context = context;
    }

    InputFile find(String path) {
      InputFile exact = context.fileSystem().inputFile(context.fileSystem().predicates().hasPath(path));
      if (exact != null) {
        return exact;
      }
      if (byLowerCase == null) {
        byLowerCase = new HashMap<>();
        for (InputFile f : context.fileSystem().inputFiles(context.fileSystem().predicates().all())) {
          // A null value marks a case clash: no guess.
          byLowerCase.merge(key(f.relativePath()), f, (a, b) -> null);
        }
      }
      return byLowerCase.get(key(path));
    }

    private static String key(String path) {
      String p = path.replace('\\', '/');
      return (p.startsWith("./") ? p.substring(2) : p).toLowerCase(Locale.ROOT);
    }
  }

  private static int publishFiles(SensorContext context, Report report) {
    FileLookup lookup = new FileLookup(context);
    int published = 0;
    for (Map.Entry<String, Report.FileEntry> e : report.files.entrySet()) {
      InputFile file = lookup.find(e.getKey());
      if (file == null) {
        LOG.debug("Mutation Report: {} is not part of the analysis, skipped", e.getKey());
        continue;
      }
      Report.FileEntry entry = e.getValue();
      saveCounts(context, file, entry.counts.overall, MutationMetrics.Scope.OVERALL);
      saveHelpers(context, file, report.summary.overall, entry.lines, MutationMetrics.Scope.OVERALL);
      if (entry.counts.changed != null && report.summary.changed != null) {
        saveCounts(context, file, entry.counts.changed, MutationMetrics.Scope.NEW);
        saveHelpers(context, file, report.summary.changed, entry.changedLines, MutationMetrics.Scope.NEW);
      }
      published++;
    }
    if (published == 0 && !report.files.isEmpty()) {
      LOG.warn("Mutation Report: none of the {} files in the report is part of the analysis (first: {}). Check that the "
          + "report paths are relative to the project base directory.", report.files.size(),
          report.files.keySet().iterator().next());
    }
    return published;
  }

  /** Lines for density, plus project-wide totals so every component can derive its hotspot share. */
  private static void saveHelpers(SensorContext context, InputComponent file, Counts project, int lines,
      MutationMetrics.Scope scope) {
    if (lines >= 0) {
      save(context, file, MutationMetrics.Base.LINES.key(scope), Metric.ValueType.INT, lines);
    }
    save(context, file, MutationMetrics.Base.GLOBAL_TOTAL.key(scope), Metric.ValueType.INT, project.total);
    save(context, file, MutationMetrics.Base.GLOBAL_ALIVE.key(scope), Metric.ValueType.INT, project.alive());
  }

  private static void saveCounts(SensorContext context, InputComponent component, Counts c,
      MutationMetrics.Scope scope) {
    MutationMetrics.Base[] additive = {
        MutationMetrics.Base.TOTAL, MutationMetrics.Base.KILLED, MutationMetrics.Base.TIMED_OUT,
        MutationMetrics.Base.MEMORY_ERROR, MutationMetrics.Base.KILLED_TOTAL, MutationMetrics.Base.SURVIVED,
        MutationMetrics.Base.NO_COVERAGE, MutationMetrics.Base.ALIVE, MutationMetrics.Base.UNKNOWN,
        MutationMetrics.Base.SUPPRESSED};
    int[] values = {c.total, c.killed, c.timedOut, c.memoryError, c.killedTotal(), c.survived, c.noCoverage,
        c.alive(), c.unknown, c.suppressed};
    for (int i = 0; i < additive.length; i++) {
      save(context, component, additive[i].key(scope), Metric.ValueType.INT, values[i]);
    }
    if (c.testsExecuted != null) {
      save(context, component, MutationMetrics.Base.TESTS_EXECUTED.key(scope), Metric.ValueType.INT, c.testsExecuted);
    }
    if (c.testKills != null) {
      save(context, component, MutationMetrics.Base.TEST_KILLS.key(scope), Metric.ValueType.INT, c.testKills);
    }
  }

  @SuppressWarnings({"unchecked", "rawtypes"})
  private static void save(SensorContext context, InputComponent component, String key, Metric.ValueType type,
      Number value) {
    Metric metric = new Metric.Builder(key, key, type).create();
    if (type == Metric.ValueType.INT) {
      context.<Integer>newMeasure().forMetric(metric).on(component).withValue(value.intValue()).save();
    } else {
      context.<Double>newMeasure().forMetric(metric).on(component).withValue(value.doubleValue()).save();
    }
  }

  private static int publishIssues(SensorContext context, Report report) {
    FileLookup lookup = new FileLookup(context);
    int created = 0;
    if (!report.mutants.isEmpty()) {
      registerRule(context, "survived", "Mutant survived the tests",
          "A mutation testing run changed this line and no test failed. The tests execute the line but do not "
              + "check its behavior. Add or strengthen an assertion.");
      registerRule(context, "no-coverage", "Mutant not covered by any test",
          "A mutation testing run could not execute this line from any test. Add a test that reaches it.");
    }
    for (Report.Mutant m : report.mutants) {
      InputFile file = lookup.find(m.file);
      if (file == null || m.line < 1 || m.line > file.lines()) {
        continue;
      }
      boolean uncovered = m.status.equals("NO_COVERAGE");
      NewExternalIssue issue = context.newExternalIssue()
          .engineId(ENGINE_ID)
          .ruleId(uncovered ? "no-coverage" : "survived")
          .type(RuleType.CODE_SMELL)
          .severity(Severity.MAJOR)
          .cleanCodeAttribute(CleanCodeAttribute.TESTED)
          .addImpact(SoftwareQuality.MAINTAINABILITY, org.sonar.api.issue.impact.Severity.MEDIUM);
      NewIssueLocation location = issue.newLocation().on(file).at(file.selectLine(m.line)).message(uncovered
          ? "No test reaches this line (" + m.operator + " mutant not executed). Add a test that exercises it."
          : "A test executes this line but does not detect the " + m.operator + " mutation. Strengthen the assertions.");
      issue.at(location).save();
      created++;
    }
    return created;
  }

  private static void registerRule(SensorContext context, String ruleId, String name, String description) {
    context.newAdHocRule()
        .engineId(ENGINE_ID)
        .ruleId(ruleId)
        .name(name)
        .description(description)
        .type(RuleType.CODE_SMELL)
        .severity(Severity.MAJOR)
        .cleanCodeAttribute(CleanCodeAttribute.TESTED)
        .addDefaultImpact(SoftwareQuality.MAINTAINABILITY, org.sonar.api.issue.impact.Severity.MEDIUM)
        .save();
  }

  private static String round1(double v) {
    return String.valueOf(Math.round(v * 10.0) / 10.0);
  }
}
