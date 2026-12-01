package com.nice.sonar.mutation;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.sonar.api.batch.fs.internal.TestInputFileBuilder;
import org.sonar.api.batch.sensor.Sensor;
import org.sonar.api.batch.sensor.internal.DefaultSensorDescriptor;
import org.sonar.api.batch.sensor.internal.SensorContextTester;
import org.sonar.api.scanner.sensor.ProjectSensor;

class MutationReportSensorTest {

  @TempDir
  Path dir;
  SensorContextTester context;

  @BeforeEach
  void setUp() throws IOException {
    context = SensorContextTester.create(dir);
    context.fileSystem().add(new TestInputFileBuilder("p", "src/a.ts").setModuleBaseDir(dir)
        .setLines(50).setOriginalLineEndOffsets(new int[50]).setOriginalLineStartOffsets(new int[50])
        .setContents("x\n".repeat(50)).build());
    context.fileSystem().add(new TestInputFileBuilder("p", "tool/b.py").setModuleBaseDir(dir)
        .setLines(30).setOriginalLineEndOffsets(new int[30]).setOriginalLineStartOffsets(new int[30])
        .setContents("x\n".repeat(30)).build());
  }

  private void report(String json) throws IOException {
    Files.createDirectories(dir.resolve(".sonar"));
    Files.writeString(dir.resolve(".sonar/mutation-report.json"), json, StandardCharsets.UTF_8);
    context.settings().setProperty(MutationReportSensor.REPORT_PATH, ".sonar/mutation-report.json");
  }

  private Integer fileInt(String file, String metric) {
    var m = context.measure("p:" + file, metric);
    return m == null ? null : (Integer) m.value();
  }

  private Integer projectInt(String metric) {
    var m = context.measure(context.project().key(), metric);
    return m == null ? null : (Integer) m.value();
  }

  private Double projectDouble(String metric) {
    var m = context.measure(context.project().key(), metric);
    return m == null ? null : (Double) m.value();
  }

  @Test
  void isOnlyActiveWhenTheReportPathIsConfigured() {
    DefaultSensorDescriptor descriptor = new DefaultSensorDescriptor();
    new MutationReportSensor().describe(descriptor);
    assertThat(descriptor.configurationPredicate()).isNotNull();
    assertThat(descriptor.configurationPredicate().test(context.config())).isFalse();
    context.settings().setProperty(MutationReportSensor.REPORT_PATH, "x.json");
    assertThat(descriptor.configurationPredicate().test(context.config())).isTrue();
  }

  @Test
  void publishesProjectCountsForBothScopes() throws IOException {
    report(TestReports.VALID);
    new MutationReportSensor().execute(context);

    assertThat(projectInt("mutation_total")).isEqualTo(30);
    assertThat(projectInt("mutation_killed")).isEqualTo(22);
    assertThat(projectInt("mutation_killed_total")).isEqualTo(24);
    assertThat(projectInt("mutation_alive")).isEqualTo(6);
    assertThat(projectInt("mutation_suppressed")).isEqualTo(2);
    assertThat(projectInt("mutation_tests_executed")).isEqualTo(90);
    assertThat(projectInt("new_mutation_total")).isEqualTo(11);
    assertThat(projectInt("new_mutation_killed")).isEqualTo(9);
    assertThat(projectDouble("mutation_threshold")).isEqualTo(80.0);
  }

  @Test
  void publishesTheRunFactsAndThePortfolioWhenGiven() throws IOException {
    report(TestReports.VALID);
    context.settings().setProperty(MutationReportSensor.PORTFOLIO, "  Routing ");
    new MutationReportSensor().execute(context);

    assertThat(projectDouble("new_mutation_score_before")).isEqualTo(55.5);
    assertThat(projectInt("mutation_run_duration")).isEqualTo(754);
    assertThat(context.measure(context.project().key(), "mutation_portfolio").value()).isEqualTo("Routing");
  }

  @Test
  void leavesTheRunFactsAndPortfolioOutWhenAbsent() throws IOException {
    report("{\"schemaVersion\":1,\"summary\":{\"overall\":{\"killed\":1}}}");
    context.settings().setProperty(MutationReportSensor.PORTFOLIO, "   ");
    new MutationReportSensor().execute(context);

    assertThat(context.measure(context.project().key(), "new_mutation_score_before")).isNull();
    assertThat(context.measure(context.project().key(), "mutation_run_duration")).isNull();
    assertThat(context.measure(context.project().key(), "mutation_portfolio")).isNull();
  }

  @Test
  void leavesPercentagesToTheServerSideComputers() throws IOException {
    report(TestReports.VALID);
    new MutationReportSensor().execute(context);
    assertThat(context.measure(context.project().key(), "mutation_score")).isNull();
    assertThat(context.measure(context.project().key(), "new_mutation_score")).isNull();
  }

  @Test
  void publishesPerFileCountsAndHelpersForFilesInTheAnalysis() throws IOException {
    report(TestReports.VALID);
    new MutationReportSensor().execute(context);

    assertThat(fileInt("src/a.ts", "mutation_total")).isEqualTo(20);
    assertThat(fileInt("src/a.ts", "mutation_survived")).isEqualTo(5);
    assertThat(fileInt("src/a.ts", "new_mutation_survived")).isEqualTo(2);
    assertThat(fileInt("src/a.ts", "mutation_lines")).isEqualTo(40);
    assertThat(fileInt("src/a.ts", "new_mutation_lines")).isEqualTo(8);
    assertThat(fileInt("src/a.ts", "mutation_global_total")).isEqualTo(30);
    assertThat(fileInt("src/a.ts", "mutation_global_alive")).isEqualTo(6);
    assertThat(fileInt("tool/b.py", "mutation_no_coverage")).isEqualTo(1);
    // python has no new-code data
    assertThat(fileInt("tool/b.py", "new_mutation_total")).isNull();
    // a file Sonar does not analyze is skipped, not an error
    assertThat(context.measure("p:src/missing.ts", "mutation_total")).isNull();
  }

  @Test
  void bucketsLanguagesAndPublishesTheFixedPerLanguageSet() throws IOException {
    report(TestReports.VALID);
    new MutationReportSensor().execute(context);

    assertThat(projectDouble("mutation_typescript_score")).isEqualTo(75.0);
    assertThat(projectInt("mutation_typescript_total")).isEqualTo(20);
    assertThat(projectInt("mutation_python_killed")).isEqualTo(7);
    assertThat(projectDouble("new_mutation_typescript_score")).isEqualTo(100.0 * 9 / 11);
    // cobol is not in the fixed list: lands in "other" (and has no score, total is 0)
    assertThat(projectInt("mutation_other_total")).isEqualTo(0);
    assertThat(projectDouble("mutation_other_score")).isNull();
  }

  @Test
  void raisesExternalIssuesOnlyForMutantsInTheAnalysisWithValidLines() throws IOException {
    report(TestReports.VALID);
    new MutationReportSensor().execute(context);

    assertThat(context.allExternalIssues()).hasSize(2);
    assertThat(context.allExternalIssues()).extracting(i -> i.ruleId())
        .containsExactlyInAnyOrder("survived", "no-coverage");
    assertThat(context.allExternalIssues()).allSatisfy(i -> assertThat(i.engineId()).isEqualTo("mutation-report"));
    assertThat(context.allAdHocRules()).extracting(r -> r.ruleId())
        .containsExactlyInAnyOrder("survived", "no-coverage");
  }

  private static String fileReport(String path) {
    return "{\"schemaVersion\":1,\"summary\":{\"overall\":{\"total\":4,\"killed\":3,\"survived\":1}},"
        + "\"files\":{\"" + path.replace("\\", "\\\\") + "\":{\"language\":\"typescript\",\"lines\":50,"
        + "\"overall\":{\"total\":4,\"killed\":3,\"survived\":1}}},"
        + "\"mutants\":[{\"file\":\"" + path.replace("\\", "\\\\") + "\",\"line\":3,\"operator\":\"X\",\"status\":\"SURVIVED\"}]}";
  }

  @Test
  void matchesPathsThatDifferInLetterCaseOrUseWindowsStyle() throws IOException {
    for (String path : new String[] {"SRC/A.ts", "Src\\a.ts", ".\\src\\a.ts", "./src/a.ts"}) {
      setUp();
      report(fileReport(path));
      new MutationReportSensor().execute(context);
      assertThat(fileInt("src/a.ts", "mutation_total")).as(path).isEqualTo(4);
      assertThat(context.allExternalIssues()).as(path).hasSize(1);
    }
  }

  @Test
  void doesNotGuessBetweenTwoFilesThatDifferOnlyInCase() throws IOException {
    context.fileSystem().add(new TestInputFileBuilder("p", "src/A.ts").setModuleBaseDir(dir)
        .setLines(50).setOriginalLineEndOffsets(new int[50]).setOriginalLineStartOffsets(new int[50])
        .setContents("x\n".repeat(50)).build());
    report(fileReport("SRC/a.TS"));
    new MutationReportSensor().execute(context);
    assertThat(fileInt("src/a.ts", "mutation_total")).isNull();
    assertThat(fileInt("src/A.ts", "mutation_total")).isNull();
  }

  @Test
  void aReportWhoseFilesAllMissTheAnalysisStillPublishesTheProjectAndWarns() throws IOException {
    report(fileReport("other/place.ts"));
    new MutationReportSensor().execute(context);
    assertThat(projectInt("mutation_total")).isEqualTo(4);
    assertThat(context.allExternalIssues()).isEmpty();
  }

  @Test
  void aMissingReportIsAWarningNotAFailure() {
    context.settings().setProperty(MutationReportSensor.REPORT_PATH, ".sonar/nope.json");
    new MutationReportSensor().execute(context);
    assertThat(context.allExternalIssues()).isEmpty();
  }

  @Test
  void anInvalidReportFailsTheScanWithAClearMessage() throws IOException {
    report("{\"schemaVersion\": 7, \"summary\": {\"overall\": {}}}");
    assertThatThrownBy(() -> new MutationReportSensor().execute(context))
        .isInstanceOf(IllegalStateException.class)
        .hasMessageContaining("Invalid mutation report")
        .hasMessageContaining("unsupported schemaVersion 7");
  }

  /**
   * A module-level Sensor runs once per Maven/Gradle module and saves the same project measures each time:
   * the scanner then fails with "Can not add the same measure twice". A ProjectSensor runs once per analysis.
   */
  @Test
  void runsOncePerAnalysisAsAProjectSensor() {
    // Sensor extends ProjectSensor, so being a ProjectSensor is not enough: it must not be a module Sensor.
    assertThat(ProjectSensor.class).isAssignableFrom(MutationReportSensor.class);
    assertThat(Sensor.class.isAssignableFrom(MutationReportSensor.class)).isFalse();
  }

  /**
   * Covers one report spanning several module directories. It cannot tell module-level from project-level
   * execution (SensorContextTester calls execute directly): that is pinned by runsOncePerAnalysisAsAProjectSensor.
   */
  @Test
  void publishesFilesAndIssuesForSeveralModulesFromOneReport() throws IOException {
    for (String path : new String[] {"impl/src/Const.java", "it/src/Util.java"}) {
      context.fileSystem().add(new TestInputFileBuilder("p", path).setModuleBaseDir(dir)
          .setLines(10).setOriginalLineEndOffsets(new int[10]).setOriginalLineStartOffsets(new int[10])
          .setContents("x\n".repeat(10)).build());
    }
    report("""
        {"schemaVersion": 1, "run": {},
         "summary": {"overall": {"total": 4, "killed": 2, "survived": 1, "noCoverage": 1}},
         "languages": {"java": {"overall": {"total": 4, "killed": 2, "survived": 1, "noCoverage": 1}}},
         "files": {
           "impl/src/Const.java": {"language": "java", "lines": 10, "overall": {"total": 2, "killed": 1, "survived": 1}},
           "it/src/Util.java": {"language": "java", "lines": 10, "overall": {"total": 2, "killed": 1, "noCoverage": 1}}},
         "mutants": [
           {"file": "impl/src/Const.java", "line": 3, "operator": "MathMutator", "status": "SURVIVED"},
           {"file": "it/src/Util.java", "line": 4, "operator": "MathMutator", "status": "NO_COVERAGE"}]}
        """);
    new MutationReportSensor().execute(context);

    assertThat(fileInt("impl/src/Const.java", "mutation_total")).isEqualTo(2);
    assertThat(fileInt("it/src/Util.java", "mutation_no_coverage")).isEqualTo(1);
    assertThat(context.allExternalIssues()).hasSize(2);
  }

  @Test
  void aReportWithZeroMutantsPublishesWithoutAScore() throws IOException {
    report("{\"schemaVersion\": 1, \"run\": {}, \"summary\": {\"overall\": {\"total\": 0}}}");
    new MutationReportSensor().execute(context);
    assertThat(projectInt("mutation_total")).isEqualTo(0);
    assertThat(projectDouble("mutation_score")).isNull();
  }

  @Test
  void refusesAnAgentDiffScopeScanOnTheMainBranch() throws IOException {
    report("{\"schemaVersion\":1,\"summary\":{\"overall\":{\"total\":2,\"killed\":1}}}");
    context.settings().setProperty(MutationReportSensor.SOURCE, "agent");
    context.settings().setProperty(MutationReportSensor.SCOPE, "diff");
    assertThatThrownBy(() -> new MutationReportSensor().execute(context))
        .isInstanceOf(IllegalStateException.class)
        .hasMessageContaining("main branch")
        .hasMessageContaining("changed lines only");
    assertThat(projectInt("mutation_total")).isNull();
  }

  @Test
  void theAgentMarkIsReadWithoutRegardToCaseOrSpaces() throws IOException {
    report("{\"schemaVersion\":1,\"summary\":{\"overall\":{\"total\":2,\"killed\":1}}}");
    context.settings().setProperty(MutationReportSensor.SOURCE, " Agent ");
    context.settings().setProperty(MutationReportSensor.SCOPE, "DIFF");
    assertThatThrownBy(() -> new MutationReportSensor().execute(context))
        .isInstanceOf(IllegalStateException.class)
        .hasMessageContaining("main branch");
    assertThat(projectInt("mutation_total")).isNull();
  }

  @Test
  void allowsAnAgentDiffScopeScanOnAPullRequestOrANamedBranch() throws IOException {
    report("{\"schemaVersion\":1,\"summary\":{\"overall\":{\"total\":2,\"killed\":1}}}");
    context.settings().setProperty(MutationReportSensor.SOURCE, "agent");
    context.settings().setProperty(MutationReportSensor.SCOPE, "diff");
    context.settings().setProperty("sonar.pullrequest.key", "7");
    new MutationReportSensor().execute(context);
    assertThat(projectInt("mutation_total")).isEqualTo(2);
  }

  @Test
  void allowsAFullScopeAgentScanAndAnyCiScanOnTheMainBranch() throws IOException {
    report("{\"schemaVersion\":1,\"summary\":{\"overall\":{\"total\":2,\"killed\":1}}}");
    context.settings().setProperty(MutationReportSensor.SOURCE, "agent");
    context.settings().setProperty(MutationReportSensor.SCOPE, "full");
    new MutationReportSensor().execute(context);
    assertThat(projectInt("mutation_total")).isEqualTo(2);
  }

  @Test
  void aCiScanWithoutTheAgentMarkIsNotRefused() throws IOException {
    report("{\"schemaVersion\":1,\"summary\":{\"overall\":{\"total\":2,\"killed\":1}}}");
    new MutationReportSensor().execute(context);
    assertThat(projectInt("mutation_total")).isEqualTo(2);
  }
}
